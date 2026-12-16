"""安全加固模块：Redis 滑动/固定窗口限流、客户端 IP 解析、CORS 与密钥策略校验。"""

import logging
import os
from typing import List

from fastapi import HTTPException, Request

logger = logging.getLogger("cf-recommender.security")


def get_client_ip(request: Request) -> str:
    """优先取反代透传的 X-Real-IP / X-Forwarded-For 第一跳。"""
    if request is None:
        return "unknown"
    real_ip = (request.headers.get("X-Real-IP") or "").strip()
    if real_ip:
        return real_ip[:64]
    xff = (request.headers.get("X-Forwarded-For") or "").strip()
    if xff:
        first = xff.split(",")[0].strip()
        if first:
            return first[:64]
    if request.client and request.client.host:
        return str(request.client.host)[:64]
    return "unknown"


def enforce_rate_limit(
    redis_client,
    scope: str,
    subject: str,
    limit: int,
    window_sec: int,
    detail: str = "请求过于频繁，请稍后再试",
) -> None:
    """基于 Redis 的原子计数限流（防暴力枚举 Key、防恶意刷爆上游 CF API）。"""
    if limit <= 0 or window_sec <= 0 or redis_client is None:
        return
    key = f"cf:rl:{scope}:{subject}"
    try:
        pipe = redis_client.pipeline()
        pipe.incr(key)
        pipe.ttl(key)
        count, ttl = pipe.execute()
        if int(count) == 1 or int(ttl) < 0:
            redis_client.expire(key, window_sec)
        if int(count) > limit:
            raise HTTPException(status_code=429, detail=detail)
    except HTTPException:
        raise
    except Exception:
        # Redis 短暂抖动时不阻断正常业务
        return


def parse_cors_origins() -> List[str]:
    """读取 CORS_ORIGINS 环境变量（逗号分隔），未配置时保持 ['*'] 兼容油猴插件与历史部署。"""
    raw = (os.getenv("CORS_ORIGINS", "") or "").strip()
    if not raw or raw == "*":
        return ["*"]
    origins = [o.strip().rstrip("/") for o in raw.split(",") if o.strip()]
    # 始终保留 Codeforces 页面以便油猴脚本访问
    if "https://codeforces.com" not in origins:
        origins.append("https://codeforces.com")
    return origins


def resolve_api_key_secret(database_url: str) -> str:
    """优先使用独立 API_KEY_ENC_SECRET；若回退至 DATABASE_URL 则打印明确安全警告。"""
    explicit = (os.getenv("API_KEY_ENC_SECRET", "") or "").strip()
    if explicit:
        return explicit
    if database_url:
        logger.warning(
            "API_KEY_ENC_SECRET is not set; falling back to DATABASE_URL. "
            "Set a dedicated API_KEY_ENC_SECRET in .env so DB password rotation will not invalidate API keys."
        )
        return database_url
    return "cf-recommender-local-dev-secret"
