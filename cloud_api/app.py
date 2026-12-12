import hashlib
import json
import os
import secrets
import string
import time
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional

import psycopg
import redis
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

DATABASE_URL = os.getenv("DATABASE_URL", "")
REDIS_URL = os.getenv("REDIS_URL", "redis://127.0.0.1:6379/0")
ROOM_TTL_SECONDS = 24 * 3600
ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # 排除易混淆字符 0/O/1/I

redis_client = redis.Redis.from_url(REDIS_URL, decode_responses=True, socket_timeout=3)


def get_db():
    if not DATABASE_URL:
        raise HTTPException(status_code=500, detail="DATABASE_URL not configured")
    return psycopg.connect(DATABASE_URL, autocommit=True)


def hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def init_schema() -> None:
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS accounts (
                    id TEXT PRIMARY KEY,
                    cf_handle TEXT NOT NULL DEFAULT '',
                    token_hash TEXT UNIQUE NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );

                CREATE TABLE IF NOT EXISTS bookmarks (
                    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                    problem_id TEXT NOT NULL,
                    title TEXT NOT NULL DEFAULT '',
                    url TEXT NOT NULL DEFAULT '',
                    rating INT NOT NULL DEFAULT 0,
                    solved INT NOT NULL DEFAULT 0,
                    tags_json TEXT NOT NULL DEFAULT '[]',
                    note TEXT NOT NULL DEFAULT '',
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    PRIMARY KEY (account_id, problem_id)
                );

                CREATE TABLE IF NOT EXISTS skips (
                    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                    problem_id TEXT NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    PRIMARY KEY (account_id, problem_id)
                );
                """
            )


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_schema()
    yield


app = FastAPI(
    title="cf-recommender Cloud API",
    version="1.0.0",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)


def require_account(authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing Bearer sync token")
    raw = authorization[7:].strip()
    if len(raw) < 16:
        raise HTTPException(status_code=401, detail="Invalid sync token")
    th = hash_token(raw)
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id, cf_handle FROM accounts WHERE token_hash = %s", (th,))
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=401, detail="Unknown or expired sync token")
            return {"id": row[0], "cf_handle": row[1]}


# ==================== 请求模型 ====================
class AuthInitReq(BaseModel):
    cf_handle: str = Field(default="", max_length=64)


class BookmarkUpsertReq(BaseModel):
    problem_id: str = Field(..., min_length=2, max_length=32)
    title: str = Field(default="", max_length=256)
    url: str = Field(default="", max_length=512)
    rating: int = Field(default=0, ge=0, le=4000)
    solved: int = Field(default=0, ge=0)
    tags: List[str] = Field(default_factory=list, max_length=20)
    note: str = Field(default="", max_length=2000)


class SkipSyncReq(BaseModel):
    problem_ids: List[str] = Field(default_factory=list, max_length=500)


class RoomMemberIn(BaseModel):
    handle: str = Field(..., min_length=1, max_length=64)
    rating: int = Field(default=0, ge=0, le=4000)
    maxRating: int = Field(default=0, ge=0, le=4000)
    rank: str = Field(default="", max_length=64)
    avatar: str = Field(default="", max_length=512)


class RoomCreateReq(BaseModel):
    title: str = Field(default="团队模拟赛", max_length=100)
    duration_min: int = Field(default=120, ge=15, le=600)
    members: List[RoomMemberIn] = Field(default_factory=list, max_length=10)
    problems: List[Dict[str, Any]] = Field(..., min_length=1, max_length=20)
    start_now: bool = Field(default=False)


class RoomStartReq(BaseModel):
    duration_min: Optional[int] = Field(default=None, ge=15, le=600)


# ==================== 健康检查 ====================
@app.get("/api/v1/health")
def health():
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT 1")
    pong = redis_client.ping()
    return {"status": "ok", "postgres": True, "redis": bool(pong)}


# ==================== 零门槛 Sync Token 鉴权 ====================
@app.post("/api/v1/auth/init")
def auth_init(req: AuthInitReq, authorization: Optional[str] = Header(default=None)):
    # 若已带有效 Token，直接复用并更新 handle
    if authorization and authorization.startswith("Bearer "):
        raw = authorization[7:].strip()
        if len(raw) >= 16:
            th = hash_token(raw)
            with get_db() as conn:
                with conn.cursor() as cur:
                    cur.execute("SELECT id, cf_handle FROM accounts WHERE token_hash = %s", (th,))
                    row = cur.fetchone()
                    if row:
                        handle = req.cf_handle.strip() or row[1]
                        if handle != row[1]:
                            cur.execute(
                                "UPDATE accounts SET cf_handle = %s, updated_at = NOW() WHERE id = %s",
                                (handle, row[0]),
                            )
                        return {"account_id": row[0], "cf_handle": handle, "token": raw, "reused": True}

    account_id = f"acc_{secrets.token_hex(8)}"
    raw_token = f"cfrec_{secrets.token_urlsafe(24)}"
    th = hash_token(raw_token)
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO accounts (id, cf_handle, token_hash) VALUES (%s, %s, %s)",
                (account_id, req.cf_handle.strip(), th),
            )
    return {"account_id": account_id, "cf_handle": req.cf_handle.strip(), "token": raw_token, "reused": False}


# ==================== 云端收藏夹 / 补题本（PostgreSQL） ====================
@app.get("/api/v1/bookmarks")
def list_bookmarks(account: Dict[str, Any] = Depends(require_account)):
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT problem_id, title, url, rating, solved, tags_json, note,
                       EXTRACT(EPOCH FROM created_at)::BIGINT,
                       EXTRACT(EPOCH FROM updated_at)::BIGINT
                FROM bookmarks
                WHERE account_id = %s
                ORDER BY updated_at DESC
                LIMIT 300
                """,
                (account["id"],),
            )
            items = []
            for row in cur.fetchall():
                try:
                    tags = json.loads(row[5] or "[]")
                except Exception:
                    tags = []
                items.append(
                    {
                        "id": row[0],
                        "title": row[1],
                        "url": row[2],
                        "rating": row[3],
                        "solved": row[4],
                        "tag": tags,
                        "note": row[6],
                        "created_at": row[7] * 1000,
                        "updated_at": row[8] * 1000,
                    }
                )
    return {"bookmarks": items}


@app.post("/api/v1/bookmarks")
def upsert_bookmark(req: BookmarkUpsertReq, account: Dict[str, Any] = Depends(require_account)):
    pid = req.problem_id.strip()
    tags_json = json.dumps(req.tags[:12], ensure_ascii=False)
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO bookmarks (account_id, problem_id, title, url, rating, solved, tags_json, note, updated_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, NOW())
                ON CONFLICT (account_id, problem_id)
                DO UPDATE SET
                    title = CASE WHEN EXCLUDED.title <> '' THEN EXCLUDED.title ELSE bookmarks.title END,
                    url = CASE WHEN EXCLUDED.url <> '' THEN EXCLUDED.url ELSE bookmarks.url END,
                    rating = CASE WHEN EXCLUDED.rating > 0 THEN EXCLUDED.rating ELSE bookmarks.rating END,
                    solved = CASE WHEN EXCLUDED.solved > 0 THEN EXCLUDED.solved ELSE bookmarks.solved END,
                    tags_json = CASE WHEN EXCLUDED.tags_json <> '[]' THEN EXCLUDED.tags_json ELSE bookmarks.tags_json END,
                    note = EXCLUDED.note,
                    updated_at = NOW()
                """,
                (account["id"], pid, req.title, req.url, req.rating, req.solved, tags_json, req.note),
            )
    return {"ok": True, "problem_id": pid}


@app.delete("/api/v1/bookmarks/{problem_id}")
def delete_bookmark(problem_id: str, account: Dict[str, Any] = Depends(require_account)):
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM bookmarks WHERE account_id = %s AND problem_id = %s",
                (account["id"], problem_id.strip()),
            )
    return {"ok": True, "problem_id": problem_id.strip()}


# ==================== 云端跳过列表（PostgreSQL） ====================
@app.get("/api/v1/skips")
def list_skips(account: Dict[str, Any] = Depends(require_account)):
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT problem_id FROM skips WHERE account_id = %s ORDER BY created_at DESC LIMIT 500",
                (account["id"],),
            )
            return {"problem_ids": [r[0] for r in cur.fetchall()]}


@app.post("/api/v1/skips")
def add_skips(req: SkipSyncReq, account: Dict[str, Any] = Depends(require_account)):
    clean_ids = [p.strip() for p in req.problem_ids if p and p.strip()]
    if clean_ids:
        with get_db() as conn:
            with conn.cursor() as cur:
                for pid in clean_ids[:200]:
                    cur.execute(
                        "INSERT INTO skips (account_id, problem_id) VALUES (%s, %s) ON CONFLICT DO NOTHING",
                        (account["id"], pid),
                    )
    return {"ok": True, "count": len(clean_ids)}


@app.delete("/api/v1/skips")
def clear_skips(account: Dict[str, Any] = Depends(require_account)):
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM skips WHERE account_id = %s", (account["id"],))
    return {"ok": True}


# ==================== 团队 6 位短码模拟赛房间（Redis 24h） ====================
def generate_room_code() -> str:
    for _ in range(10):
        code = "".join(secrets.choice(ROOM_CODE_ALPHABET) for _ in range(6))
        if not redis_client.exists(f"cf:room:{code}"):
            return code
    return "".join(secrets.choice(string.ascii_uppercase + string.digits) for _ in range(8))


@app.post("/api/v1/rooms")
def create_room(req: RoomCreateReq):
    code = generate_room_code()
    now_ms = int(time.time() * 1000)
    sanitized_problems = []
    for p in req.problems[:20]:
        if not isinstance(p, dict) or not p.get("id"):
            continue
        sanitized_problems.append(
            {
                "id": str(p.get("id", "")),
                "title": str(p.get("title", "")),
                "url": str(p.get("url", "")),
                "rating": int(p.get("rating", 0) or 0),
                "solved": int(p.get("solved", 0) or 0),
                "tag": list(p.get("tag") or [])[:12],
                "analyzed_tag": list(p.get("analyzed_tag") or [])[:8],
                "reason": str(p.get("reason", "")),
                "solve_prob": float(p.get("solve_prob", 0) or 0),
            }
        )
    if not sanitized_problems:
        raise HTTPException(status_code=400, detail="Room must contain at least one problem")

    room = {
        "code": code,
        "title": req.title.strip() or "团队模拟赛",
        "duration_min": req.duration_min,
        "members": [m.model_dump() for m in req.members],
        "problems": sanitized_problems,
        "created_at": now_ms,
        "started_at": now_ms if req.start_now else 0,
    }
    redis_client.setex(f"cf:room:{code}", ROOM_TTL_SECONDS, json.dumps(room, ensure_ascii=False))
    return room


@app.get("/api/v1/rooms/{code}")
def get_room(code: str):
    clean = code.strip().upper()
    if not clean or len(clean) > 12:
        raise HTTPException(status_code=400, detail="Invalid room code")
    raw = redis_client.get(f"cf:room:{clean}")
    if not raw:
        raise HTTPException(status_code=404, detail="房间不存在或已超过 24 小时过期")
    return json.loads(raw)


@app.post("/api/v1/rooms/{code}/start")
def start_room_timer(code: str, req: RoomStartReq):
    clean = code.strip().upper()
    key = f"cf:room:{clean}"
    raw = redis_client.get(key)
    if not raw:
        raise HTTPException(status_code=404, detail="房间不存在或已过期")
    room = json.loads(raw)
    if req.duration_min is not None:
        room["duration_min"] = req.duration_min
    room["started_at"] = int(time.time() * 1000)
    ttl = redis_client.ttl(key)
    redis_client.setex(key, max(ttl, 3600), json.dumps(room, ensure_ascii=False))
    return room
