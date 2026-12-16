"""全局分布式 Codeforces API 协调限流器（基于 Redis，避免多 worker/staging 并发触发 CF 429）。"""

import time

# 原子 Lua 脚本：预约下一个允许访问 CF API 的毫秒时间戳，返回需要等待的毫秒数
_RESERVE_SLOT_LUA = """
local key = KEYS[1]
local now_ms = tonumber(ARGV[1])
local min_interval = tonumber(ARGV[2])
local max_wait = tonumber(ARGV[3])

local next_allowed = tonumber(redis.call('GET', key) or '0')
if next_allowed <= now_ms then
    redis.call('SET', key, tostring(now_ms + min_interval), 'PX', 30000)
    return 0
end

local wait_ms = next_allowed - now_ms
if wait_ms > max_wait then
    return -1
end

redis.call('SET', key, tostring(next_allowed + min_interval), 'PX', 30000)
return wait_ms
"""


def acquire_cf_api_slot(
    redis_client,
    min_interval_ms: int = 320,
    max_wait_sec: float = 3.5,
    bucket_key: str = "cf:ratelimit:outbound:cfapi",
) -> bool:
    """
    在多进程/多环境之间协调对 codeforces.com/api 的请求节拍（默认 ~3 req/s）。
    若 Redis 不可用则自动降级直接放行，绝不影响可用性。
    """
    if redis_client is None:
        return True
    try:
        now_ms = int(time.time() * 1000)
        wait_ms = int(
            redis_client.eval(
                _RESERVE_SLOT_LUA,
                1,
                bucket_key,
                now_ms,
                int(min_interval_ms),
                int(max_wait_sec * 1000),
            )
        )
        if wait_ms > 0:
            time.sleep(min(max_wait_sec, wait_ms / 1000.0))
            return True
        if wait_ms == -1:
            # 排队过长时短退避后放行，避免请求雪崩卡死
            time.sleep(0.5)
            return False
        return True
    except Exception:
        return True
