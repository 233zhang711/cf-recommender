"""1v1 Duel 实时推送模块：基于 Redis Pub/Sub + SSE (Server-Sent Events)，大幅减少轮询风暴。"""

import asyncio
import json
import time
from typing import Any, AsyncIterator, Dict, Optional

import redis as sync_redis


def duel_channel_name(code: str) -> str:
    return f"cf:duel:chan:{(code or '').strip().upper()}"


def publish_duel_update(redis_client, code: str, duel_payload: Optional[Dict[str, Any]]) -> None:
    """当对局状态变化（应战、提交核验、认输、结算）时向 Redis 频道广播最新完整状态。"""
    if redis_client is None or not code or not isinstance(duel_payload, dict):
        return
    try:
        msg = json.dumps(duel_payload, ensure_ascii=False, separators=(",", ":"))
        redis_client.publish(duel_channel_name(code), msg)
    except Exception:
        pass


async def iter_duel_sse_events(
    redis_url: str,
    code: str,
    initial_payload: Dict[str, Any],
    max_duration_sec: int = 300,
    keepalive_sec: int = 15,
) -> AsyncIterator[str]:
    """
    异步 SSE 事件流：
      - 连接建立后立刻下发当前最新状态快照；
      - 监听 Redis Pub/Sub，一旦对方应战或提交核验成功，毫秒级推送到双方及观战者浏览器；
      - 每 15s 发送注释心跳保持 Nginx 反代长连接；
      - 对局进入终态（finished/cancelled/declined/expired）或到达最大连接时长后优雅关闭。
    """
    yield f"event: duel\ndata: {json.dumps(initial_payload, ensure_ascii=False, separators=(',', ':'))}\n\n"

    terminal_statuses = {"finished", "cancelled", "declined", "expired"}
    if initial_payload.get("status") in terminal_statuses:
        return

    client = None
    pubsub = None
    channel = duel_channel_name(code)
    start_ts = time.monotonic()
    last_ping = start_ts

    try:
        client = sync_redis.Redis.from_url(redis_url, decode_responses=True, socket_timeout=2)
        pubsub = client.pubsub(ignore_subscribe_messages=True)
        pubsub.subscribe(channel)

        while (time.monotonic() - start_ts) < max_duration_sec:
            msg = await asyncio.to_thread(pubsub.get_message, True, 1.0)
            now = time.monotonic()
            if msg and msg.get("type") == "message" and msg.get("data"):
                raw_data = str(msg["data"])
                yield f"event: duel\ndata: {raw_data}\n\n"
                last_ping = now
                try:
                    parsed = json.loads(raw_data)
                    if isinstance(parsed, dict) and parsed.get("status") in terminal_statuses:
                        break
                except Exception:
                    pass
            elif (now - last_ping) >= keepalive_sec:
                yield ": keepalive\n\n"
                last_ping = now
    except asyncio.CancelledError:
        return
    except Exception:
        return
    finally:
        try:
            if pubsub is not None:
                pubsub.close()
        except Exception:
            pass
        try:
            if client is not None:
                client.close()
        except Exception:
            pass
