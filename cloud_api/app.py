import base64
import gzip
import hashlib
import hmac
import json
import math
import os
import re
import secrets
import string
import time
import urllib.error
import urllib.parse
import urllib.request
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional, Tuple

import psycopg
import redis
from fastapi import Body, Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field

APP_ENV = (os.getenv("APP_ENV", "prod") or "prod").strip().lower()
DATABASE_URL = os.getenv("DATABASE_URL", "")
REDIS_URL = os.getenv("REDIS_URL", "redis://127.0.0.1:6379/0")
BRPC_PROFILE_URL = os.getenv("BRPC_PROFILE_URL", "http://127.0.0.1/HttpService/Profile")
FEEDBACK_ADMIN_KEY = os.getenv("FEEDBACK_ADMIN_KEY", "").strip()
FEEDBACK_UPLOAD_DIR = os.getenv("FEEDBACK_UPLOAD_DIR", "/opt/cf-recommender/feedback_uploads")
MAX_SCREENSHOTS_PER_FEEDBACK = 3
MAX_SCREENSHOT_BYTES = 900 * 1024
DATA_IMAGE_RE = re.compile(r"^data:image/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$", re.IGNORECASE)
ROOM_TTL_SECONDS = 24 * 3600
FEEDBACK_RATE_LIMIT = 5
FEEDBACK_RATE_WINDOW = 600
CHALLENGE_TTL_SECONDS = 300
TEMP_SESSION_HOURS = 4
ALLOWED_LONG_TTL_DAYS = (0, 7, 30, 90)
TRUSTED_DEVICE_DAYS = 180
API_KEY_ENC_SECRET = os.getenv("API_KEY_ENC_SECRET", "") or DATABASE_URL or "cf-recommender-local-dev-secret"
ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # 排除易混淆字符 0/O/1/I
HANDLE_RE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
CLASSIC_CE_PROBLEMS = [
    (4, "A", "Watermelon"),
    (71, "A", "Way Too Long Words"),
    (231, "A", "Team"),
    (1, "A", "Theatre Square"),
    (50, "A", "Domino piling"),
]

redis_client = redis.Redis.from_url(REDIS_URL, decode_responses=True, socket_timeout=3)


def get_db():
    if not DATABASE_URL:
        raise HTTPException(status_code=500, detail="DATABASE_URL not configured")
    return psycopg.connect(DATABASE_URL, autocommit=True)


def hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def _api_key_cipher_keys() -> Tuple[bytes, bytes]:
    enc_key = hashlib.sha256(f"cfrec-apikey-enc-v1:{API_KEY_ENC_SECRET}".encode("utf-8")).digest()
    mac_key = hashlib.sha256(f"cfrec-apikey-mac-v1:{API_KEY_ENC_SECRET}".encode("utf-8")).digest()
    return enc_key, mac_key


def _xor_keystream(enc_key: bytes, nonce: bytes, data: bytes) -> bytes:
    out = bytearray(len(data))
    block_idx = 0
    pos = 0
    while pos < len(data):
        ks = hmac.new(enc_key, nonce + block_idx.to_bytes(4, "big"), hashlib.sha256).digest()
        chunk = data[pos : pos + len(ks)]
        for i, b in enumerate(chunk):
            out[pos + i] = b ^ ks[i]
        pos += len(chunk)
        block_idx += 1
    return bytes(out)


def encrypt_api_key(plain: str) -> str:
    if not plain:
        return ""
    enc_key, mac_key = _api_key_cipher_keys()
    nonce = secrets.token_bytes(16)
    ct = _xor_keystream(enc_key, nonce, plain.encode("utf-8"))
    mac = hmac.new(mac_key, nonce + ct, hashlib.sha256).digest()
    return "v1:" + base64.urlsafe_b64encode(nonce + ct + mac).decode("ascii")


def decrypt_api_key(blob: str) -> str:
    if not blob or not blob.startswith("v1:"):
        return ""
    try:
        raw = base64.urlsafe_b64decode(blob[3:].encode("ascii"))
        if len(raw) <= 48:
            return ""
        nonce = raw[:16]
        mac = raw[-32:]
        ct = raw[16:-32]
        enc_key, mac_key = _api_key_cipher_keys()
        expected = hmac.new(mac_key, nonce + ct, hashlib.sha256).digest()
        if not hmac.compare_digest(mac, expected):
            return ""
        return _xor_keystream(enc_key, nonce, ct).decode("utf-8")
    except Exception:
        return ""


def normalize_session_policy(session_mode: str = "long", ttl_days: int = 30) -> Tuple[str, int, Optional[int]]:
    mode = (session_mode or "long").strip().lower()
    if mode == "temp":
        return "temp", 0, TEMP_SESSION_HOURS * 3600
    try:
        days = int(ttl_days)
    except Exception:
        days = 30
    if days not in ALLOWED_LONG_TTL_DAYS:
        days = 30
    return "long", days, (days * 86400 if days > 0 else None)


def extract_bearer_token(authorization: Optional[str]) -> str:
    if not authorization or not authorization.startswith("Bearer "):
        return ""
    raw = authorization[7:].strip()
    return raw if len(raw) >= 16 else ""


def init_schema() -> None:
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS accounts (
                    id TEXT PRIMARY KEY,
                    cf_handle TEXT NOT NULL DEFAULT '',
                    token_hash TEXT UNIQUE NOT NULL,
                    verified_handle TEXT NOT NULL DEFAULT '',
                    verified_handle_lower TEXT,
                    verified_at TIMESTAMPTZ,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );

                ALTER TABLE accounts ADD COLUMN IF NOT EXISTS verified_handle TEXT NOT NULL DEFAULT '';
                ALTER TABLE accounts ADD COLUMN IF NOT EXISTS verified_handle_lower TEXT;
                ALTER TABLE accounts ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;
                ALTER TABLE accounts ADD COLUMN IF NOT EXISTS api_key_hash TEXT;
                ALTER TABLE accounts ADD COLUMN IF NOT EXISTS api_key_enc TEXT NOT NULL DEFAULT '';
                ALTER TABLE accounts ADD COLUMN IF NOT EXISTS api_key_updated_at TIMESTAMPTZ;

                CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_verified_handle_lower
                    ON accounts (verified_handle_lower)
                    WHERE verified_handle_lower IS NOT NULL AND verified_handle_lower <> '';

                CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_api_key_hash
                    ON accounts (api_key_hash)
                    WHERE api_key_hash IS NOT NULL AND api_key_hash <> '';

                CREATE TABLE IF NOT EXISTS account_tokens (
                    token_hash TEXT PRIMARY KEY,
                    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                    device_label TEXT NOT NULL DEFAULT '',
                    session_mode TEXT NOT NULL DEFAULT 'long',
                    ttl_days INT NOT NULL DEFAULT 0,
                    expires_at TIMESTAMPTZ,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );

                ALTER TABLE account_tokens ADD COLUMN IF NOT EXISTS session_mode TEXT NOT NULL DEFAULT 'long';
                ALTER TABLE account_tokens ADD COLUMN IF NOT EXISTS ttl_days INT NOT NULL DEFAULT 0;
                ALTER TABLE account_tokens ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

                CREATE INDEX IF NOT EXISTS idx_account_tokens_account_id
                    ON account_tokens (account_id);

                CREATE TABLE IF NOT EXISTS trusted_devices (
                    device_token_hash TEXT PRIMARY KEY,
                    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                    device_label TEXT NOT NULL DEFAULT 'web',
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '180 days')
                );

                CREATE INDEX IF NOT EXISTS idx_trusted_devices_account_id
                    ON trusted_devices (account_id);

                INSERT INTO account_tokens (token_hash, account_id, device_label)
                SELECT token_hash, id, 'legacy'
                FROM accounts
                WHERE token_hash IS NOT NULL AND token_hash <> ''
                ON CONFLICT (token_hash) DO NOTHING;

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

                CREATE TABLE IF NOT EXISTS account_workspace (
                    account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
                    payload_json TEXT NOT NULL DEFAULT '{}',
                    updated_at_ms BIGINT NOT NULL DEFAULT 0,
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );

                CREATE TABLE IF NOT EXISTS feedback_reports (
                    id TEXT PRIMARY KEY,
                    account_id TEXT NOT NULL DEFAULT '',
                    cf_handle TEXT NOT NULL DEFAULT '',
                    client_source TEXT NOT NULL DEFAULT 'web',
                    env TEXT NOT NULL DEFAULT 'prod',
                    category TEXT NOT NULL DEFAULT 'bug',
                    message TEXT NOT NULL,
                    contact TEXT NOT NULL DEFAULT '',
                    snapshot_json TEXT NOT NULL DEFAULT '{}',
                    attachments_json TEXT NOT NULL DEFAULT '[]',
                    user_agent TEXT NOT NULL DEFAULT '',
                    page_url TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'open',
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );

                ALTER TABLE feedback_reports ADD COLUMN IF NOT EXISTS env TEXT NOT NULL DEFAULT 'prod';
                ALTER TABLE feedback_reports ADD COLUMN IF NOT EXISTS attachments_json TEXT NOT NULL DEFAULT '[]';

                CREATE INDEX IF NOT EXISTS idx_feedback_reports_created_at
                    ON feedback_reports (created_at DESC);

                CREATE TABLE IF NOT EXISTS tier_samples (
                    handle_lower TEXT PRIMARY KEY,
                    handle TEXT NOT NULL,
                    tier_key TEXT NOT NULL,
                    rating INT NOT NULL,
                    max_rating INT NOT NULL DEFAULT 0,
                    total_solved INT NOT NULL DEFAULT 0,
                    tag_thetas_json TEXT NOT NULL DEFAULT '{}',
                    sampled_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );

                ALTER TABLE tier_samples ADD COLUMN IF NOT EXISTS max_rating INT NOT NULL DEFAULT 0;

                CREATE INDEX IF NOT EXISTS idx_tier_samples_tier_key
                    ON tier_samples (tier_key, sampled_at DESC);

                CREATE TABLE IF NOT EXISTS tier_benchmarks (
                    tier_key TEXT NOT NULL,
                    tag TEXT NOT NULL,
                    sample_count INT NOT NULL DEFAULT 0,
                    p10 REAL NOT NULL,
                    p25 REAL NOT NULL,
                    p50 REAL NOT NULL,
                    p75 REAL NOT NULL,
                    p90 REAL NOT NULL,
                    p95 REAL NOT NULL,
                    p99 REAL NOT NULL,
                    mean_val REAL NOT NULL,
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    PRIMARY KEY (tier_key, tag)
                );

                CREATE TABLE IF NOT EXISTS organizations (
                    id TEXT PRIMARY KEY,
                    code TEXT UNIQUE NOT NULL,
                    name TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    owner_account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                    invite_token TEXT NOT NULL,
                    is_public BOOLEAN NOT NULL DEFAULT TRUE,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );

                CREATE TABLE IF NOT EXISTS org_members (
                    org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
                    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                    cf_handle TEXT NOT NULL,
                    role TEXT NOT NULL DEFAULT 'member',
                    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    PRIMARY KEY (org_id, account_id)
                );

                CREATE INDEX IF NOT EXISTS idx_org_members_account_id
                    ON org_members (account_id);

                CREATE TABLE IF NOT EXISTS org_invitations (
                    id TEXT PRIMARY KEY,
                    org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
                    inviter_account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                    inviter_handle TEXT NOT NULL,
                    target_handle TEXT NOT NULL,
                    target_handle_lower TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'pending',
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    responded_at TIMESTAMPTZ
                );

                CREATE INDEX IF NOT EXISTS idx_org_invitations_target_lower
                    ON org_invitations (target_handle_lower, status);

                CREATE TABLE IF NOT EXISTS org_stats_cache (
                    org_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
                    payload_json TEXT NOT NULL DEFAULT '{}',
                    refreshed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );

                CREATE TABLE IF NOT EXISTS user_notifications (
                    id TEXT PRIMARY KEY,
                    target_handle_lower TEXT NOT NULL,
                    kind TEXT NOT NULL DEFAULT 'info',
                    title TEXT NOT NULL,
                    body TEXT NOT NULL DEFAULT '',
                    meta_json TEXT NOT NULL DEFAULT '{}',
                    is_read BOOLEAN NOT NULL DEFAULT FALSE,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );

                CREATE INDEX IF NOT EXISTS idx_user_notifications_target
                    ON user_notifications (target_handle_lower, created_at DESC);
                """
            )


def find_account_by_raw_token(cur, raw_token: str) -> Optional[Dict[str, Any]]:
    if not raw_token:
        return None
    th = hash_token(raw_token)
    cur.execute(
        """
        SELECT a.id, a.cf_handle, a.verified_handle,
               t.session_mode, t.ttl_days,
               EXTRACT(EPOCH FROM t.expires_at)::BIGINT,
               (t.expires_at IS NOT NULL AND t.expires_at <= NOW()) AS is_expired
        FROM account_tokens t
        JOIN accounts a ON a.id = t.account_id
        WHERE t.token_hash = %s
        """,
        (th,),
    )
    row = cur.fetchone()
    if row:
        if row[6]:
            cur.execute("DELETE FROM account_tokens WHERE token_hash = %s", (th,))
            return None
        cur.execute("UPDATE account_tokens SET last_used_at = NOW() WHERE token_hash = %s", (th,))
        return {
            "id": row[0],
            "cf_handle": row[1] or "",
            "verified_handle": row[2] or "",
            "is_verified": bool(row[2]),
            "token_hash": th,
            "is_api_key": False,
            "session_mode": str(row[3] or "long"),
            "ttl_days": int(row[4] or 0),
            "expires_at_ms": int(row[5]) * 1000 if row[5] is not None else None,
        }

    # 兼容直接使用账号专属 API Key (cfk_...)
    cur.execute(
        """
        SELECT id, cf_handle, verified_handle
        FROM accounts
        WHERE api_key_hash = %s
        """,
        (th,),
    )
    arow = cur.fetchone()
    if arow:
        return {
            "id": arow[0],
            "cf_handle": arow[1] or "",
            "verified_handle": arow[2] or "",
            "is_verified": bool(arow[2]),
            "token_hash": "",
            "is_api_key": True,
            "session_mode": "api_key",
            "ttl_days": 0,
            "expires_at_ms": None,
        }
    return None


def ensure_account_api_key(cur, account_id: str, force_reset: bool = False) -> Tuple[str, int]:
    if not force_reset:
        cur.execute(
            """
            SELECT api_key_enc, EXTRACT(EPOCH FROM api_key_updated_at)::BIGINT
            FROM accounts
            WHERE id = %s
            """,
            (account_id,),
        )
        row = cur.fetchone()
        if row and row[0]:
            plain = decrypt_api_key(str(row[0]))
            if plain:
                ts_ms = int(row[1]) * 1000 if row[1] is not None else int(time.time() * 1000)
                return plain, ts_ms

    raw_key = f"cfk_{secrets.token_urlsafe(28)}"
    kh = hash_token(raw_key)
    enc = encrypt_api_key(raw_key)
    cur.execute(
        """
        UPDATE accounts
        SET api_key_hash = %s,
            api_key_enc = %s,
            api_key_updated_at = NOW(),
            updated_at = NOW()
        WHERE id = %s
        """,
        (kh, enc, account_id),
    )
    return raw_key, int(time.time() * 1000)


def issue_device_token(
    cur,
    account_id: str,
    device_label: str = "web",
    session_mode: str = "long",
    ttl_days: int = 0,
) -> Tuple[str, str, int, Optional[int]]:
    mode, norm_days, ttl_sec = normalize_session_policy(session_mode, ttl_days)
    raw_token = f"cfrec_{secrets.token_urlsafe(24)}"
    th = hash_token(raw_token)
    if ttl_sec is not None:
        cur.execute(
            """
            INSERT INTO account_tokens (token_hash, account_id, device_label, session_mode, ttl_days, expires_at)
            VALUES (%s, %s, %s, %s, %s, NOW() + (%s * INTERVAL '1 second'))
            RETURNING EXTRACT(EPOCH FROM expires_at)::BIGINT
            """,
            (th, account_id, (device_label or "web")[:32], mode, norm_days, ttl_sec),
        )
        exp_row = cur.fetchone()
        exp_ms = int(exp_row[0]) * 1000 if exp_row and exp_row[0] is not None else None
    else:
        cur.execute(
            """
            INSERT INTO account_tokens (token_hash, account_id, device_label, session_mode, ttl_days, expires_at)
            VALUES (%s, %s, %s, %s, %s, NULL)
            """,
            (th, account_id, (device_label or "web")[:32], mode, 0),
        )
        exp_ms = None
    return raw_token, mode, norm_days, exp_ms


def issue_trusted_device(cur, account_id: str, device_label: str = "web") -> str:
    raw_dev = f"cfdev_{secrets.token_urlsafe(28)}"
    dh = hash_token(raw_dev)
    cur.execute(
        """
        INSERT INTO trusted_devices (device_token_hash, account_id, device_label, expires_at)
        VALUES (%s, %s, %s, NOW() + (%s * INTERVAL '1 day'))
        """,
        (dh, account_id, (device_label or "web")[:32], TRUSTED_DEVICE_DAYS),
    )
    return raw_dev


def fetch_cf_api_json(endpoint: str, params: Dict[str, Any], timeout: int = 10) -> Dict[str, Any]:
    qs = urllib.parse.urlencode(params)
    url = f"https://codeforces.com/api/{endpoint}?{qs}"
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "cf-recommender-cloud-api/1.1",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        body = ""
        try:
            body = e.read().decode("utf-8", errors="replace")
            parsed = json.loads(body)
            if isinstance(parsed, dict) and parsed.get("comment"):
                raise HTTPException(status_code=400, detail=f"Codeforces 返回错误: {parsed['comment']}")
        except HTTPException:
            raise
        except Exception:
            pass
        raise HTTPException(status_code=502, detail=f"Codeforces API 请求失败 (HTTP {e.code})")
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"无法连接 Codeforces API，请稍后重试 ({type(e).__name__})")

    try:
        data = json.loads(raw)
    except Exception:
        raise HTTPException(status_code=502, detail="Codeforces API 响应解析失败")

    if not isinstance(data, dict) or data.get("status") != "OK":
        comment = data.get("comment", "未知错误") if isinstance(data, dict) else "未知错误"
        raise HTTPException(status_code=400, detail=f"Codeforces API 错误: {comment}")
    return data


def pick_ce_challenge_problem(submissions: List[Dict[str, Any]]) -> Tuple[int, str, str, int]:
    """优先挑选用户已 AC 的题目，避免污染未 AC 题目的 Attempted 状态。"""
    solved_map: Dict[str, Tuple[int, str, str]] = {}
    latest_ce_by_pid: Dict[str, int] = {}

    for sub in submissions:
        if not isinstance(sub, dict):
            continue
        prob = sub.get("problem") or {}
        cid = prob.get("contestId")
        idx = str(prob.get("index") or "").strip()
        if not isinstance(cid, int) or cid <= 0 or cid >= 100000 or not idx:
            continue
        pid = f"{cid}{idx}"
        verdict = sub.get("verdict")
        sub_id = int(sub.get("id") or 0)
        if verdict == "COMPILATION_ERROR" and sub_id > latest_ce_by_pid.get(pid, 0):
            latest_ce_by_pid[pid] = sub_id
        if verdict == "OK" and pid not in solved_map:
            solved_map[pid] = (cid, idx, str(prob.get("name") or pid))

    for cid, idx, name in CLASSIC_CE_PROBLEMS:
        pid = f"{cid}{idx}"
        if pid in solved_map:
            scid, sidx, sname = solved_map[pid]
            return scid, sidx, sname, latest_ce_by_pid.get(pid, 0)

    if solved_map:
        first_pid = next(iter(solved_map.keys()))
        scid, sidx, sname = solved_map[first_pid]
        return scid, sidx, sname, latest_ce_by_pid.get(first_pid, 0)

    cid, idx, name = CLASSIC_CE_PROBLEMS[0]
    return cid, idx, name, latest_ce_by_pid.get(f"{cid}{idx}", 0)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_schema()
    yield


app = FastAPI(
    title="cf-recommender Cloud API",
    version="1.1.0",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization", "X-Admin-Key"],
)


def require_account(authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    raw = extract_bearer_token(authorization)
    if not raw:
        raise HTTPException(status_code=401, detail="Missing or invalid Bearer sync token")
    with get_db() as conn:
        with conn.cursor() as cur:
            acc = find_account_by_raw_token(cur, raw)
            if not acc:
                raise HTTPException(status_code=401, detail="Unknown or expired sync token")
            return acc


# ==================== 请求模型 ====================
class AuthInitReq(BaseModel):
    cf_handle: str = Field(default="", max_length=64)
    device_label: str = Field(default="web", max_length=32)


class CfChallengeReq(BaseModel):
    handle: str = Field(..., min_length=1, max_length=64)


class CfVerifyReq(BaseModel):
    challenge_id: str = Field(..., min_length=8, max_length=64)
    device_label: str = Field(default="web", max_length=32)
    session_mode: str = Field(default="long", max_length=16)
    ttl_days: int = Field(default=30, ge=0, le=365)
    remember_device: bool = Field(default=True)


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


class WorkspaceSyncReq(BaseModel):
    personal_items: List[Dict[str, Any]] = Field(default_factory=list, max_length=30)
    personal_rating: int = Field(default=1100, ge=0, le=4500)
    upsolve_items: List[Dict[str, Any]] = Field(default_factory=list, max_length=30)
    team_items: List[Dict[str, Any]] = Field(default_factory=list, max_length=30)
    team_members: List[Dict[str, Any]] = Field(default_factory=list, max_length=12)
    active_room: Optional[Dict[str, Any]] = Field(default=None)
    prefs: Dict[str, Any] = Field(default_factory=dict)
    updated_at_ms: int = Field(default=0, ge=0)
    force: bool = Field(default=False)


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


class FeedbackCreateReq(BaseModel):
    category: str = Field(default="bug", max_length=32)
    message: str = Field(..., min_length=2, max_length=3000)
    contact: str = Field(default="", max_length=128)
    cf_handle: str = Field(default="", max_length=64)
    client_source: str = Field(default="web", max_length=32)
    page_url: str = Field(default="", max_length=512)
    snapshot: Optional[Dict[str, Any]] = Field(default=None)
    screenshots: List[str] = Field(default_factory=list, max_length=3)


class FeedbackStatusUpdateReq(BaseModel):
    status: str = Field(..., min_length=2, max_length=24)


# ==================== 健康检查 ====================
@app.get("/api/v1/health")
def health():
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT 1")
    pong = redis_client.ping()
    return {"status": "ok", "env": APP_ENV, "postgres": True, "redis": bool(pong)}


@app.get("/api/v1/cf-avatar")
def proxy_cf_avatar(url: str = ""):
    raw = url.strip()
    if raw.startswith("//"):
        raw = "https:" + raw
    parsed = urllib.parse.urlparse(raw)
    if parsed.scheme not in ("http", "https") or parsed.netloc.lower() != "userpic.codeforces.org":
        raise HTTPException(status_code=400, detail="Only userpic.codeforces.org avatars are allowed")
    req = urllib.request.Request(
        raw,
        headers={"User-Agent": "cf-recommender-cloud-api/1.2", "Accept": "image/*"},
    )
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            ctype = (resp.headers.get("Content-Type") or "image/jpeg").split(";")[0].strip().lower()
            if not ctype.startswith("image/"):
                raise HTTPException(status_code=502, detail="Invalid avatar content type")
            data = resp.read(512 * 1024 + 1)
            if len(data) > 512 * 1024:
                raise HTTPException(status_code=502, detail="Avatar too large")
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=502, detail="Failed to fetch avatar")
    return Response(
        content=data,
        media_type=ctype,
        headers={"Cache-Control": "public, max-age=86400"},
    )


@app.get("/api/v1/tier-benchmarks")
def get_tier_benchmarks():
    cache_key = "cf:tier_benchmarks:v1"
    try:
        cached = redis_client.get(cache_key)
        if cached:
            return json.loads(cached)
    except Exception:
        pass

    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT tier_key, COUNT(*) FROM tier_samples GROUP BY tier_key")
            tier_counts = {str(r[0]): int(r[1] or 0) for r in cur.fetchall()}

            cur.execute(
                """
                SELECT tier_key, tag, sample_count, p10, p25, p50, p75, p90, p95, p99, mean_val,
                       EXTRACT(EPOCH FROM updated_at)::BIGINT
                FROM tier_benchmarks
                ORDER BY tier_key, tag
                """
            )
            rows = cur.fetchall()

    tiers: Dict[str, Dict[str, Any]] = {}
    latest_ts = 0
    for r in rows:
        tk = str(r[0])
        tag = str(r[1])
        ts = int(r[11] or 0) * 1000
        if ts > latest_ts:
            latest_ts = ts
        if tk not in tiers:
            tiers[tk] = {"sample_count": tier_counts.get(tk, int(r[2] or 0)), "tags": {}}
        tiers[tk]["tags"][tag] = {
            "n": int(r[2] or 0),
            "p10": round(float(r[3]), 1),
            "p25": round(float(r[4]), 1),
            "p50": round(float(r[5]), 1),
            "p75": round(float(r[6]), 1),
            "p90": round(float(r[7]), 1),
            "p95": round(float(r[8]), 1),
            "p99": round(float(r[9]), 1),
            "mean": round(float(r[10]), 1),
        }

    total_samples = sum(tier_counts.values())
    payload = {
        "source": "empirical" if total_samples > 0 and tiers else "none",
        "total_samples": total_samples,
        "updated_at": latest_ts,
        "tiers": tiers,
    }
    try:
        redis_client.setex(cache_key, 300, json.dumps(payload, ensure_ascii=False))
    except Exception:
        pass
    return payload


# ==================== 账户与多设备 Sync Token 鉴权 ====================
@app.post("/api/v1/auth/init")
def auth_init(req: AuthInitReq, authorization: Optional[str] = Header(default=None)):
    raw = extract_bearer_token(authorization)
    with get_db() as conn:
        with conn.cursor() as cur:
            if raw:
                acc = find_account_by_raw_token(cur, raw)
                if acc:
                    handle = req.cf_handle.strip() or acc["cf_handle"]
                    if handle != acc["cf_handle"] and not acc["is_verified"]:
                        cur.execute(
                            "UPDATE accounts SET cf_handle = %s, updated_at = NOW() WHERE id = %s",
                            (handle, acc["id"]),
                        )
                    return {
                        "account_id": acc["id"],
                        "cf_handle": acc["verified_handle"] or handle,
                        "verified_handle": acc["verified_handle"],
                        "is_verified": acc["is_verified"],
                        "token": raw,
                        "reused": True,
                    }

            account_id = f"acc_{secrets.token_hex(8)}"
            raw_token = f"cfrec_{secrets.token_urlsafe(24)}"
            th = hash_token(raw_token)
            clean_handle = req.cf_handle.strip()
            cur.execute(
                "INSERT INTO accounts (id, cf_handle, token_hash) VALUES (%s, %s, %s)",
                (account_id, clean_handle, th),
            )
            cur.execute(
                "INSERT INTO account_tokens (token_hash, account_id, device_label) VALUES (%s, %s, %s)",
                (th, account_id, (req.device_label or "web")[:32]),
            )
    return {
        "account_id": account_id,
        "cf_handle": clean_handle,
        "verified_handle": "",
        "is_verified": False,
        "token": raw_token,
        "reused": False,
    }


@app.get("/api/v1/auth/me")
def auth_me(account: Dict[str, Any] = Depends(require_account)):
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT COUNT(*)
                FROM account_tokens
                WHERE account_id = %s AND (expires_at IS NULL OR expires_at > NOW())
                """,
                (account["id"],),
            )
            device_count = int(cur.fetchone()[0])
            cur.execute(
                """
                SELECT COUNT(*)
                FROM trusted_devices
                WHERE account_id = %s AND expires_at > NOW()
                """,
                (account["id"],),
            )
            trusted_device_count = int(cur.fetchone()[0])
            cur.execute("SELECT COUNT(*) FROM bookmarks WHERE account_id = %s", (account["id"],))
            bookmark_count = int(cur.fetchone()[0])

            api_key = ""
            api_key_updated_at_ms = 0
            if account["is_verified"]:
                api_key, api_key_updated_at_ms = ensure_account_api_key(cur, account["id"], force_reset=False)

    return {
        "account_id": account["id"],
        "cf_handle": account["verified_handle"] or account["cf_handle"],
        "verified_handle": account["verified_handle"],
        "is_verified": account["is_verified"],
        "device_count": device_count,
        "trusted_device_count": trusted_device_count,
        "bookmark_count": bookmark_count,
        "api_key": api_key,
        "api_key_updated_at_ms": api_key_updated_at_ms,
        "session_mode": account.get("session_mode", "long"),
        "ttl_days": account.get("ttl_days", 0),
        "expires_at_ms": account.get("expires_at_ms"),
    }


class AuthCloneReq(BaseModel):
    device_label: str = Field(default="web", max_length=32)
    session_mode: str = Field(default="long", max_length=16)
    ttl_days: int = Field(default=30, ge=0, le=365)
    remember_device: bool = Field(default=False)


@app.post("/api/v1/auth/clone")
def auth_clone(req: AuthCloneReq, account: Dict[str, Any] = Depends(require_account)):
    """导入密钥或跨端桥接时，为新设备签发独立会话 token，避免一端退登误注销另一端。"""
    with get_db() as conn:
        with conn.cursor() as cur:
            new_token, norm_mode, norm_days, exp_ms = issue_device_token(
                cur,
                account["id"],
                req.device_label or "web",
                req.session_mode,
                req.ttl_days,
            )
            api_key = ""
            trusted_device_token = ""
            if account["is_verified"]:
                api_key, _ = ensure_account_api_key(cur, account["id"], force_reset=False)
                if norm_mode == "long" and req.remember_device:
                    trusted_device_token = issue_trusted_device(cur, account["id"], req.device_label or "web")
    return {
        "ok": True,
        "account_id": account["id"],
        "cf_handle": account["verified_handle"] or account["cf_handle"],
        "verified_handle": account["verified_handle"],
        "is_verified": account["is_verified"],
        "token": new_token,
        "api_key": api_key,
        "session_mode": norm_mode,
        "ttl_days": norm_days,
        "expires_at_ms": exp_ms,
        "trusted_device_token": trusted_device_token,
    }


class AuthLoginKeyReq(BaseModel):
    key: str = Field(..., min_length=16, max_length=256)
    device_label: str = Field(default="web", max_length=32)
    session_mode: str = Field(default="long", max_length=16)
    ttl_days: int = Field(default=30, ge=0, le=365)
    remember_device: bool = Field(default=True)


@app.post("/api/v1/auth/login-key")
def auth_login_key(req: AuthLoginKeyReq):
    """使用账号专属 API Key (cfk_...) 或有效设备密钥登录，签发独立会话 Token。"""
    raw_key = req.key.strip().strip('"').strip("'")
    with get_db() as conn:
        with conn.cursor() as cur:
            acc = find_account_by_raw_token(cur, raw_key)
            if not acc:
                raise HTTPException(status_code=401, detail="密钥无效、已过期或已重置，请核对后重试")
            if not acc["is_verified"]:
                raise HTTPException(
                    status_code=400,
                    detail="该密钥尚未绑定 CF 账号（为临时匿名密钥），请直接使用 Codeforces CE 验证绑定",
                )
            new_token, norm_mode, norm_days, exp_ms = issue_device_token(
                cur,
                acc["id"],
                req.device_label or "web",
                req.session_mode,
                req.ttl_days,
            )
            api_key, api_key_ts = ensure_account_api_key(cur, acc["id"], force_reset=False)
            trusted_device_token = ""
            if norm_mode == "long" and req.remember_device:
                trusted_device_token = issue_trusted_device(cur, acc["id"], req.device_label or "web")

    return {
        "ok": True,
        "account_id": acc["id"],
        "cf_handle": acc["verified_handle"] or acc["cf_handle"],
        "verified_handle": acc["verified_handle"],
        "is_verified": True,
        "token": new_token,
        "api_key": api_key,
        "api_key_updated_at_ms": api_key_ts,
        "session_mode": norm_mode,
        "ttl_days": norm_days,
        "expires_at_ms": exp_ms,
        "trusted_device_token": trusted_device_token,
    }


class ApiKeyResetReq(BaseModel):
    revoke_other_sessions: bool = Field(default=True)
    revoke_trusted_devices: bool = Field(default=False)
    keep_trusted_device_token: str = Field(default="", max_length=256)


@app.post("/api/v1/auth/api-key/reset")
def auth_reset_api_key(req: ApiKeyResetReq, account: Dict[str, Any] = Depends(require_account)):
    """重置账号唯一专属 API Key（防泄露），可选同时下线其他已登录设备。"""
    if not account["is_verified"]:
        raise HTTPException(status_code=403, detail="请先绑定 Codeforces 账号后再管理专属 API Key")

    with get_db() as conn:
        with conn.cursor() as cur:
            new_api_key, updated_ms = ensure_account_api_key(cur, account["id"], force_reset=True)
            revoked_sessions = 0
            revoked_devices = 0

            if req.revoke_other_sessions:
                if account.get("token_hash"):
                    cur.execute(
                        "DELETE FROM account_tokens WHERE account_id = %s AND token_hash <> %s",
                        (account["id"], account["token_hash"]),
                    )
                else:
                    cur.execute("DELETE FROM account_tokens WHERE account_id = %s", (account["id"],))
                revoked_sessions = cur.rowcount or 0

            if req.revoke_trusted_devices:
                keep_raw = req.keep_trusted_device_token.strip()
                if keep_raw:
                    cur.execute(
                        "DELETE FROM trusted_devices WHERE account_id = %s AND device_token_hash <> %s",
                        (account["id"], hash_token(keep_raw)),
                    )
                else:
                    cur.execute("DELETE FROM trusted_devices WHERE account_id = %s", (account["id"],))
                revoked_devices = cur.rowcount or 0

    return {
        "ok": True,
        "api_key": new_api_key,
        "api_key_updated_at_ms": updated_ms,
        "revoked_sessions": revoked_sessions,
        "revoked_devices": revoked_devices,
    }


class RevokeOthersReq(BaseModel):
    also_revoke_trusted_devices: bool = Field(default=False)
    keep_trusted_device_token: str = Field(default="", max_length=256)


@app.post("/api/v1/auth/sessions/revoke-others")
def auth_revoke_other_sessions(req: RevokeOthersReq, account: Dict[str, Any] = Depends(require_account)):
    """一键下线除当前设备外的其他所有会话（可选同时撤销其他已记住的设备）。"""
    if not account["is_verified"]:
        raise HTTPException(status_code=403, detail="请先绑定 Codeforces 账号")

    with get_db() as conn:
        with conn.cursor() as cur:
            if account.get("token_hash"):
                cur.execute(
                    "DELETE FROM account_tokens WHERE account_id = %s AND token_hash <> %s",
                    (account["id"], account["token_hash"]),
                )
            else:
                cur.execute("DELETE FROM account_tokens WHERE account_id = %s", (account["id"],))
            revoked_sessions = cur.rowcount or 0

            revoked_devices = 0
            if req.also_revoke_trusted_devices:
                keep_raw = req.keep_trusted_device_token.strip()
                if keep_raw:
                    cur.execute(
                        "DELETE FROM trusted_devices WHERE account_id = %s AND device_token_hash <> %s",
                        (account["id"], hash_token(keep_raw)),
                    )
                else:
                    cur.execute("DELETE FROM trusted_devices WHERE account_id = %s", (account["id"],))
                revoked_devices = cur.rowcount or 0

    return {
        "ok": True,
        "revoked_sessions": revoked_sessions,
        "revoked_devices": revoked_devices,
    }


class TrustedLoginReq(BaseModel):
    device_token: str = Field(..., min_length=16, max_length=256)
    device_label: str = Field(default="web", max_length=32)
    session_mode: str = Field(default="long", max_length=16)
    ttl_days: int = Field(default=30, ge=0, le=365)


@app.post("/api/v1/auth/trusted/login")
def auth_trusted_login(req: TrustedLoginReq):
    """已认证设备一键免验证重新登录。"""
    raw_dev = req.device_token.strip()
    dh = hash_token(raw_dev)
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT a.id, a.cf_handle, a.verified_handle,
                       (d.expires_at <= NOW()) AS is_expired
                FROM trusted_devices d
                JOIN accounts a ON a.id = d.account_id
                WHERE d.device_token_hash = %s
                """,
                (dh,),
            )
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=401, detail="本机快捷登录记录已失效或已被移除，请重新验证")
            if row[3] or not row[2]:
                cur.execute("DELETE FROM trusted_devices WHERE device_token_hash = %s", (dh,))
                raise HTTPException(status_code=401, detail="本机快捷登录记录已过期，请重新验证")

            acc_id, cf_handle, verified_handle = row[0], row[1] or "", row[2] or ""
            cur.execute(
                """
                UPDATE trusted_devices
                SET last_used_at = NOW(),
                    expires_at = NOW() + (%s * INTERVAL '1 day')
                WHERE device_token_hash = %s
                """,
                (TRUSTED_DEVICE_DAYS, dh),
            )
            new_token, norm_mode, norm_days, exp_ms = issue_device_token(
                cur,
                acc_id,
                req.device_label or "web",
                req.session_mode,
                req.ttl_days,
            )
            api_key, api_key_ts = ensure_account_api_key(cur, acc_id, force_reset=False)

    return {
        "ok": True,
        "account_id": acc_id,
        "cf_handle": verified_handle or cf_handle,
        "verified_handle": verified_handle,
        "is_verified": True,
        "token": new_token,
        "api_key": api_key,
        "api_key_updated_at_ms": api_key_ts,
        "session_mode": norm_mode,
        "ttl_days": norm_days,
        "expires_at_ms": exp_ms,
    }


class TrustedForgetReq(BaseModel):
    device_token: str = Field(..., min_length=16, max_length=256)


@app.post("/api/v1/auth/trusted/forget")
def auth_trusted_forget(req: TrustedForgetReq):
    """移除本机已记住的快捷登录凭证。"""
    dh = hash_token(req.device_token.strip())
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM trusted_devices WHERE device_token_hash = %s", (dh,))
    return {"ok": True}


class LogoutReq(BaseModel):
    forget_device_token: str = Field(default="", max_length=256)


@app.post("/api/v1/auth/logout")
def auth_logout(
    req: Optional[LogoutReq] = Body(default=None),
    account: Dict[str, Any] = Depends(require_account),
):
    with get_db() as conn:
        with conn.cursor() as cur:
            if account.get("token_hash"):
                cur.execute("DELETE FROM account_tokens WHERE token_hash = %s", (account["token_hash"],))
            if req and req.forget_device_token.strip():
                cur.execute(
                    "DELETE FROM trusted_devices WHERE device_token_hash = %s",
                    (hash_token(req.forget_device_token.strip()),),
                )
    return {"ok": True}


# ==================== Codeforces CE 无密码归属认证 ====================
@app.post("/api/v1/auth/cf/challenge")
def cf_auth_challenge(req: CfChallengeReq):
    raw_handle = req.handle.strip()
    if not HANDLE_RE.match(raw_handle):
        raise HTTPException(status_code=400, detail="请输入有效的 Codeforces 用户名")

    # 1. 验证 CF 用户名真实存在并获取规范大小写
    info_data = fetch_cf_api_json("user.info", {"handles": raw_handle}, timeout=10)
    users = info_data.get("result") or []
    if not users or not isinstance(users[0], dict):
        raise HTTPException(status_code=404, detail=f"未找到 Codeforces 用户 {raw_handle}")
    user_info = users[0]
    canonical_handle = str(user_info.get("handle") or raw_handle)
    avatar = str(user_info.get("titlePhoto") or user_info.get("avatar") or "")
    rating = int(user_info.get("rating") or 0)

    # 2. 拉取近期提交，优先挑选该用户已 AC 的题目交 CE（零污染、零罚时）
    recent_subs: List[Dict[str, Any]] = []
    try:
        st_data = fetch_cf_api_json("user.status", {"handle": canonical_handle, "from": 1, "count": 40}, timeout=8)
        if isinstance(st_data.get("result"), list):
            recent_subs = st_data["result"]
    except HTTPException:
        recent_subs = []

    contest_id, index, problem_name, baseline_ce_id = pick_ce_challenge_problem(recent_subs)
    problem_id = f"{contest_id}{index}"
    challenge_id = secrets.token_hex(12)
    now_ts = int(time.time())
    ce_snippet = f"// CF-Recommender Auth #{challenge_id[:8]}\nINTENTIONAL_COMPILATION_ERROR_FOR_AUTH;"

    payload = {
        "challenge_id": challenge_id,
        "handle": canonical_handle,
        "handle_lower": canonical_handle.lower(),
        "avatar": avatar,
        "rating": rating,
        "contest_id": contest_id,
        "index": index,
        "problem_id": problem_id,
        "problem_name": problem_name,
        "baseline_ce_id": baseline_ce_id,
        "created_at": now_ts,
        "expires_at": now_ts + CHALLENGE_TTL_SECONDS,
    }
    redis_client.setex(f"cf:auth:challenge:{challenge_id}", CHALLENGE_TTL_SECONDS, json.dumps(payload, ensure_ascii=False))

    return {
        "challenge_id": challenge_id,
        "handle": canonical_handle,
        "avatar": avatar,
        "rating": rating,
        "problem_id": problem_id,
        "problem_name": problem_name,
        "problem_url": f"https://codeforces.com/problemset/problem/{contest_id}/{index}",
        "submit_url": f"https://codeforces.com/problemset/submit/{contest_id}/{index}",
        "ce_snippet": ce_snippet,
        "expires_in": CHALLENGE_TTL_SECONDS,
    }


@app.post("/api/v1/auth/cf/verify")
def cf_auth_verify(req: CfVerifyReq, authorization: Optional[str] = Header(default=None)):
    key = f"cf:auth:challenge:{req.challenge_id.strip()}"
    raw_challenge = redis_client.get(key)
    if not raw_challenge:
        raise HTTPException(status_code=400, detail="认证挑战不存在或已过期（5 分钟有效），请重新发起")

    challenge = json.loads(raw_challenge)
    handle = challenge["handle"]
    handle_lower = challenge["handle_lower"]
    target_cid = int(challenge["contest_id"])
    target_idx = str(challenge["index"])
    baseline_ce_id = int(challenge.get("baseline_ce_id") or 0)
    min_ts = int(challenge["created_at"]) - 30

    # 由服务端亲自查询 Codeforces API，杜绝前端伪造
    st_data = fetch_cf_api_json("user.status", {"handle": handle, "from": 1, "count": 15}, timeout=10)
    subs = st_data.get("result") or []

    matched_sub_id = 0
    saw_pending = False
    for sub in subs:
        if not isinstance(sub, dict):
            continue
        prob = sub.get("problem") or {}
        if int(prob.get("contestId") or 0) != target_cid or str(prob.get("index") or "") != target_idx:
            continue
        sub_id = int(sub.get("id") or 0)
        sub_ts = int(sub.get("creationTimeSeconds") or 0)
        if sub_id <= baseline_ce_id or sub_ts < min_ts:
            continue
        verdict = sub.get("verdict")
        if verdict == "COMPILATION_ERROR":
            matched_sub_id = sub_id
            break
        if verdict in (None, "", "TESTING"):
            saw_pending = True

    if not matched_sub_id:
        if saw_pending:
            raise HTTPException(
                status_code=409,
                detail=f"检测到 {handle} 在 {target_cid}{target_idx} 的新提交仍在评测中，请 3 秒后再点一次验证",
            )
        raise HTTPException(
            status_code=400,
            detail=f"暂未检测到 {handle} 在 {target_cid}{target_idx} 的新 Compilation Error 提交（请确认已提交无法编译的代码，若刚提交请等 3 秒重试）",
        )

    # 核验成功，立即销毁一次性挑战
    redis_client.delete(key)

    caller_raw = extract_bearer_token(authorization)
    merged_from_anon = False

    with get_db() as conn:
        with conn.cursor() as cur:
            caller_acc = find_account_by_raw_token(cur, caller_raw) if caller_raw else None

            cur.execute(
                "SELECT id, verified_handle FROM accounts WHERE verified_handle_lower = %s",
                (handle_lower,),
            )
            existing_verified = cur.fetchone()

            if existing_verified:
                target_account_id = existing_verified[0]
                # 更新大小写规范
                if existing_verified[1] != handle:
                    cur.execute(
                        "UPDATE accounts SET cf_handle = %s, verified_handle = %s, updated_at = NOW() WHERE id = %s",
                        (handle, handle, target_account_id),
                    )
                # 如果当前设备已有未绑定的匿名补题本，无损合并到已认证账号下
                if caller_acc and not caller_acc["is_verified"] and caller_acc["id"] != target_account_id:
                    anon_id = caller_acc["id"]
                    cur.execute(
                        """
                        INSERT INTO bookmarks (account_id, problem_id, title, url, rating, solved, tags_json, note, created_at, updated_at)
                        SELECT %s, problem_id, title, url, rating, solved, tags_json, note, created_at, updated_at
                        FROM bookmarks
                        WHERE account_id = %s
                        ON CONFLICT (account_id, problem_id) DO UPDATE SET
                            note = CASE WHEN bookmarks.note = '' AND EXCLUDED.note <> '' THEN EXCLUDED.note ELSE bookmarks.note END
                        """,
                        (target_account_id, anon_id),
                    )
                    cur.execute(
                        """
                        INSERT INTO skips (account_id, problem_id, created_at)
                        SELECT %s, problem_id, created_at
                        FROM skips
                        WHERE account_id = %s
                        ON CONFLICT DO NOTHING
                        """,
                        (target_account_id, anon_id),
                    )
                    cur.execute(
                        """
                        INSERT INTO account_workspace (account_id, payload_json, updated_at_ms, updated_at)
                        SELECT %s, payload_json, updated_at_ms, updated_at
                        FROM account_workspace
                        WHERE account_id = %s
                        ON CONFLICT (account_id) DO NOTHING
                        """,
                        (target_account_id, anon_id),
                    )
                    merged_from_anon = True

                new_token, norm_mode, norm_days, exp_ms = issue_device_token(
                    cur, target_account_id, req.device_label, req.session_mode, req.ttl_days
                )
                mode = "login"
            else:
                if caller_acc and not caller_acc["is_verified"]:
                    # 直接把当前匿名账号升级为已认证 CF 账号，老数据原地保留
                    target_account_id = caller_acc["id"]
                    cur.execute(
                        """
                        UPDATE accounts
                        SET cf_handle = %s,
                            verified_handle = %s,
                            verified_handle_lower = %s,
                            verified_at = NOW(),
                            updated_at = NOW()
                        WHERE id = %s
                        """,
                        (handle, handle, handle_lower, target_account_id),
                    )
                    if caller_acc.get("token_hash"):
                        cur.execute("DELETE FROM account_tokens WHERE token_hash = %s", (caller_acc["token_hash"],))
                    new_token, norm_mode, norm_days, exp_ms = issue_device_token(
                        cur, target_account_id, req.device_label, req.session_mode, req.ttl_days
                    )
                    mode = "bound"
                else:
                    target_account_id = f"acc_{secrets.token_hex(8)}"
                    placeholder_hash = hash_token(f"init_{secrets.token_urlsafe(16)}")
                    cur.execute(
                        """
                        INSERT INTO accounts (id, cf_handle, token_hash, verified_handle, verified_handle_lower, verified_at)
                        VALUES (%s, %s, %s, %s, %s, NOW())
                        """,
                        (target_account_id, handle, placeholder_hash, handle, handle_lower),
                    )
                    new_token, norm_mode, norm_days, exp_ms = issue_device_token(
                        cur, target_account_id, req.device_label, req.session_mode, req.ttl_days
                    )
                    mode = "created"

            api_key, api_key_ts = ensure_account_api_key(cur, target_account_id, force_reset=False)
            trusted_device_token = ""
            if norm_mode == "long" and req.remember_device:
                trusted_device_token = issue_trusted_device(cur, target_account_id, req.device_label or "web")

    return {
        "ok": True,
        "mode": mode,
        "merged_from_anon": merged_from_anon,
        "account_id": target_account_id,
        "cf_handle": handle,
        "verified_handle": handle,
        "is_verified": True,
        "submission_id": matched_sub_id,
        "token": new_token,
        "api_key": api_key,
        "api_key_updated_at_ms": api_key_ts,
        "session_mode": norm_mode,
        "ttl_days": norm_days,
        "expires_at_ms": exp_ms,
        "trusted_device_token": trusted_device_token,
    }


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


# ==================== 云端工作台全量同步（题单 / 队友 / 偏好 / 房间） ====================
def _sanitize_problem_list(items: List[Dict[str, Any]], limit: int = 24) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for p in items[:limit]:
        if not isinstance(p, dict) or not p.get("id"):
            continue
        out.append(
            {
                "id": str(p.get("id", ""))[:32],
                "title": str(p.get("title", ""))[:256],
                "url": str(p.get("url", ""))[:512],
                "rating": int(p.get("rating", 0) or 0),
                "solved": int(p.get("solved", 0) or 0),
                "tag": [str(t)[:48] for t in (p.get("tag") or [])[:12]],
                "analyzed_tag": [str(t)[:48] for t in (p.get("analyzed_tag") or [])[:8]],
                "reason": str(p.get("reason", ""))[:300],
                "solve_prob": float(p.get("solve_prob", 0) or 0),
            }
        )
    return out


def _sanitize_team_members(members: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for m in members[:10]:
        if not isinstance(m, dict) or not m.get("handle"):
            continue
        out.append(
            {
                "handle": str(m.get("handle", ""))[:64],
                "rating": int(m.get("rating", 0) or 0),
                "maxRating": int(m.get("maxRating", 0) or 0),
                "rank": str(m.get("rank", ""))[:64],
                "avatar": str(m.get("avatar", ""))[:512],
                "organization": str(m.get("organization", ""))[:128],
            }
        )
    return out


@app.get("/api/v1/workspace")
def get_workspace(account: Dict[str, Any] = Depends(require_account)):
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT payload_json, updated_at_ms FROM account_workspace WHERE account_id = %s",
                (account["id"],),
            )
            row = cur.fetchone()
    if not row:
        return {"workspace": None, "updated_at_ms": 0}
    try:
        payload = json.loads(row[0] or "{}")
    except Exception:
        payload = {}
    return {"workspace": payload, "updated_at_ms": int(row[1] or 0)}


@app.put("/api/v1/workspace")
def put_workspace(req: WorkspaceSyncReq, account: Dict[str, Any] = Depends(require_account)):
    now_ms = int(time.time() * 1000)
    ts_ms = req.updated_at_ms if req.updated_at_ms > 0 else now_ms

    active_room_clean = None
    if isinstance(req.active_room, dict) and req.active_room.get("code"):
        active_room_clean = {
            "code": str(req.active_room.get("code", ""))[:12],
            "title": str(req.active_room.get("title", "团队模拟赛"))[:100],
            "duration_min": int(req.active_room.get("duration_min", 120) or 120),
            "members": _sanitize_team_members(req.active_room.get("members") or []),
            "problems": _sanitize_problem_list(req.active_room.get("problems") or [], limit=20),
            "created_at": int(req.active_room.get("created_at", 0) or 0),
            "started_at": int(req.active_room.get("started_at", 0) or 0),
        }

    raw_prefs = req.prefs if isinstance(req.prefs, dict) else {}
    clean_prefs = {
        "diff_mode": str(raw_prefs.get("diff_mode", "moderate"))[:16],
        "count": int(raw_prefs.get("count", 6) or 6),
        "team_count": int(raw_prefs.get("team_count", 6) or 6),
        "min_contest_id": int(raw_prefs.get("min_contest_id", 0) or 0),
        "exclude_interactive": bool(raw_prefs.get("exclude_interactive", False)),
        "hide_tags": bool(raw_prefs.get("hide_tags", False)),
        "tags": [str(t)[:48] for t in (raw_prefs.get("tags") or [])[:12]],
        "handle_input": str(raw_prefs.get("handle_input", ""))[:64],
    }

    payload = {
        "personal_items": _sanitize_problem_list(req.personal_items, limit=24),
        "personal_rating": int(req.personal_rating or 1100),
        "upsolve_items": _sanitize_problem_list(req.upsolve_items, limit=24),
        "team_items": _sanitize_problem_list(req.team_items, limit=24),
        "team_members": _sanitize_team_members(req.team_members),
        "active_room": active_room_clean,
        "prefs": clean_prefs,
        "updated_at_ms": ts_ms,
    }
    payload_json = json.dumps(payload, ensure_ascii=False)

    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT payload_json, updated_at_ms FROM account_workspace WHERE account_id = %s",
                (account["id"],),
            )
            existing = cur.fetchone()
            if existing and not req.force and int(existing[1] or 0) > ts_ms:
                try:
                    cur_payload = json.loads(existing[0] or "{}")
                except Exception:
                    cur_payload = {}
                return {
                    "ok": True,
                    "stale": True,
                    "updated_at_ms": int(existing[1] or 0),
                    "workspace": cur_payload,
                }

            cur.execute(
                """
                INSERT INTO account_workspace (account_id, payload_json, updated_at_ms, updated_at)
                VALUES (%s, %s, %s, NOW())
                ON CONFLICT (account_id)
                DO UPDATE SET
                    payload_json = EXCLUDED.payload_json,
                    updated_at_ms = EXCLUDED.updated_at_ms,
                    updated_at = NOW()
                """,
                (account["id"], payload_json, ts_ms),
            )
    return {"ok": True, "stale": False, "updated_at_ms": ts_ms, "workspace": payload}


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


# ==================== 用户反馈与诊断状态快照 ====================
SENSITIVE_SNAPSHOT_KEYS = {"token", "sync_key", "authorization", "cookie", "password", "secret", "admin_key"}


def _redact_snapshot(obj: Any, depth: int = 0) -> Any:
    if depth > 6:
        return "[truncated]"
    if isinstance(obj, dict):
        cleaned: Dict[str, Any] = {}
        for k, v in list(obj.items())[:80]:
            ks = str(k)
            if any(s in ks.lower() for s in SENSITIVE_SNAPSHOT_KEYS):
                cleaned[ks] = "[redacted]"
            else:
                cleaned[ks] = _redact_snapshot(v, depth + 1)
        return cleaned
    if isinstance(obj, list):
        return [_redact_snapshot(item, depth + 1) for item in obj[:60]]
    if isinstance(obj, str):
        if obj.startswith("cfrec_"):
            return "[redacted_token]"
        return obj[:600]
    return obj


def _require_admin_key(x_admin_key: Optional[str] = Header(default=None)) -> None:
    if not FEEDBACK_ADMIN_KEY:
        raise HTTPException(status_code=503, detail="Admin key not configured on server")
    if not x_admin_key or not secrets.compare_digest(x_admin_key.strip(), FEEDBACK_ADMIN_KEY):
        raise HTTPException(status_code=403, detail="Invalid admin key")


def _save_feedback_screenshots(fb_id: str, screenshots: List[str]) -> List[Dict[str, Any]]:
    if not screenshots:
        return []
    saved: List[Dict[str, Any]] = []
    os.makedirs(FEEDBACK_UPLOAD_DIR, exist_ok=True)
    for idx, data_url in enumerate(screenshots[:MAX_SCREENSHOTS_PER_FEEDBACK]):
        if not isinstance(data_url, str):
            continue
        m = DATA_IMAGE_RE.match(data_url.strip())
        if not m:
            raise HTTPException(status_code=400, detail="截图仅支持 PNG / JPEG / WebP 格式")
        raw_ext = m.group(1).lower()
        ext = "jpg" if raw_ext == "jpeg" else raw_ext
        mime = f"image/{'jpeg' if ext == 'jpg' else ext}"
        try:
            raw_bytes = base64.b64decode(m.group(2), validate=True)
        except Exception:
            raise HTTPException(status_code=400, detail="截图数据损坏，请重新粘贴或选择图片")
        if not raw_bytes or len(raw_bytes) > MAX_SCREENSHOT_BYTES:
            raise HTTPException(status_code=400, detail="单张截图压缩后不能超过 900KB")
        filename = f"{fb_id}_{idx}.{ext}"
        full_path = os.path.join(FEEDBACK_UPLOAD_DIR, filename)
        with open(full_path, "wb") as fp:
            fp.write(raw_bytes)
        saved.append({"idx": idx, "filename": filename, "mime": mime, "bytes": len(raw_bytes)})
    return saved


@app.post("/api/v1/feedback")
def submit_feedback(
    req: FeedbackCreateReq,
    request: Request,
    authorization: Optional[str] = Header(default=None),
):
    client_ip = (
        request.headers.get("x-real-ip")
        or (request.headers.get("x-forwarded-for") or "").split(",")[0].strip()
        or (request.client.host if request.client else "unknown")
    )
    rl_key = f"cf:fb:rl:{APP_ENV}:{hashlib.sha256(client_ip.encode('utf-8')).hexdigest()[:16]}"
    try:
        cnt = redis_client.incr(rl_key)
        if cnt == 1:
            redis_client.expire(rl_key, FEEDBACK_RATE_WINDOW)
        if cnt > FEEDBACK_RATE_LIMIT:
            raise HTTPException(status_code=429, detail="提交太频繁了，请几分钟后再试")
    except HTTPException:
        raise
    except Exception:
        pass

    clean_msg = req.message.strip()
    if len(clean_msg) < 2:
        raise HTTPException(status_code=400, detail="请至少写几个字描述遇到的问题")

    category = req.category.strip().lower()
    if category not in ("bug", "recommend", "ui", "feature", "other"):
        category = "other"

    source = req.client_source.strip().lower()
    if source not in ("web", "tampermonkey"):
        source = "web"

    raw_token = extract_bearer_token(authorization)
    account_id = ""
    verified_handle = ""
    if raw_token:
        with get_db() as conn:
            with conn.cursor() as cur:
                acc = find_account_by_raw_token(cur, raw_token)
                if acc:
                    account_id = acc["id"]
                    verified_handle = acc["verified_handle"] or acc["cf_handle"]

    cf_handle = req.cf_handle.strip() or verified_handle
    user_agent = (request.headers.get("user-agent") or "")[:300]

    snapshot_safe = _redact_snapshot(req.snapshot) if isinstance(req.snapshot, dict) else {}
    snapshot_json = json.dumps(snapshot_safe, ensure_ascii=False)
    if len(snapshot_json.encode("utf-8")) > 65536:
        snapshot_json = json.dumps({"truncated": True, "summary": snapshot_json[:8000]}, ensure_ascii=False)

    fb_id = f"fb_{secrets.token_hex(6)}"
    attachments = _save_feedback_screenshots(fb_id, req.screenshots)
    attachments_json = json.dumps(attachments, ensure_ascii=False)

    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO feedback_reports
                    (id, account_id, cf_handle, client_source, env, category, message, contact, snapshot_json, attachments_json, user_agent, page_url, status)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'open')
                """,
                (
                    fb_id,
                    account_id,
                    cf_handle[:64],
                    source,
                    APP_ENV[:16],
                    category,
                    clean_msg,
                    req.contact.strip()[:128],
                    snapshot_json,
                    attachments_json,
                    user_agent,
                    req.page_url.strip()[:512],
                ),
            )

    return {
        "ok": True,
        "feedback_id": fb_id,
        "env": APP_ENV,
        "attachment_count": len(attachments),
        "created_at": int(time.time() * 1000),
    }


@app.get("/api/v1/admin/feedback")
def list_feedback_admin(
    limit: int = 30,
    status: str = "",
    env: str = "",
    _: None = Depends(_require_admin_key),
):
    safe_limit = max(1, min(100, int(limit or 30)))
    clean_status = status.strip().lower()
    clean_env = env.strip().lower()
    clauses: List[str] = []
    params: List[Any] = []
    if clean_status in ("open", "resolved", "ignored"):
        clauses.append("status = %s")
        params.append(clean_status)
    if clean_env in ("prod", "staging"):
        clauses.append("env = %s")
        params.append(clean_env)
    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    params.append(safe_limit)

    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT id, account_id, cf_handle, client_source, env, category, message, contact,
                       page_url, status, EXTRACT(EPOCH FROM created_at)::BIGINT,
                       LENGTH(snapshot_json), attachments_json
                FROM feedback_reports
                {where_sql}
                ORDER BY created_at DESC
                LIMIT %s
                """,
                tuple(params),
            )
            rows = cur.fetchall()
    items = []
    for r in rows:
        try:
            att_list = json.loads(r[12] or "[]")
        except Exception:
            att_list = []
        items.append(
            {
                "id": r[0],
                "account_id": r[1],
                "cf_handle": r[2],
                "client_source": r[3],
                "env": r[4] or "prod",
                "category": r[5],
                "message": r[6],
                "contact": r[7],
                "page_url": r[8],
                "status": r[9],
                "created_at": int(r[10] or 0) * 1000,
                "snapshot_bytes": int(r[11] or 0),
                "attachment_count": len(att_list) if isinstance(att_list, list) else 0,
            }
        )
    return {"items": items, "count": len(items)}


@app.get("/api/v1/admin/feedback/{feedback_id}")
def get_feedback_detail_admin(feedback_id: str, _: None = Depends(_require_admin_key)):
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, account_id, cf_handle, client_source, env, category, message, contact,
                       snapshot_json, attachments_json, user_agent, page_url, status, EXTRACT(EPOCH FROM created_at)::BIGINT
                FROM feedback_reports
                WHERE id = %s
                """,
                (feedback_id.strip(),),
            )
            r = cur.fetchone()
    if not r:
        raise HTTPException(status_code=404, detail="Feedback report not found")
    try:
        snapshot = json.loads(r[8] or "{}")
    except Exception:
        snapshot = {}
    try:
        raw_atts = json.loads(r[9] or "[]")
    except Exception:
        raw_atts = []
    attachments = [
        {
            "idx": a.get("idx", i),
            "mime": a.get("mime", "image/jpeg"),
            "bytes": a.get("bytes", 0),
            "image_path": f"/api/v1/admin/feedback/{r[0]}/image/{a.get('idx', i)}",
        }
        for i, a in enumerate(raw_atts)
        if isinstance(a, dict)
    ]
    return {
        "id": r[0],
        "account_id": r[1],
        "cf_handle": r[2],
        "client_source": r[3],
        "env": r[4] or "prod",
        "category": r[5],
        "message": r[6],
        "contact": r[7],
        "snapshot": snapshot,
        "attachments": attachments,
        "user_agent": r[10],
        "page_url": r[11],
        "status": r[12],
        "created_at": int(r[13] or 0) * 1000,
    }


@app.get("/api/v1/admin/feedback/{feedback_id}/image/{idx}")
def get_feedback_image_admin(feedback_id: str, idx: int, _: None = Depends(_require_admin_key)):
    if idx < 0 or idx >= MAX_SCREENSHOTS_PER_FEEDBACK:
        raise HTTPException(status_code=404, detail="Attachment not found")
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT attachments_json FROM feedback_reports WHERE id = %s",
                (feedback_id.strip(),),
            )
            row = cur.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Feedback report not found")
    try:
        atts = json.loads(row[0] or "[]")
    except Exception:
        atts = []
    target = next((a for a in atts if isinstance(a, dict) and int(a.get("idx", -1)) == idx), None)
    if not target or not target.get("filename"):
        raise HTTPException(status_code=404, detail="Attachment not found")
    safe_name = os.path.basename(str(target["filename"]))
    full_path = os.path.join(FEEDBACK_UPLOAD_DIR, safe_name)
    if not os.path.isfile(full_path):
        raise HTTPException(status_code=404, detail="Attachment file missing")
    return FileResponse(full_path, media_type=str(target.get("mime") or "image/jpeg"))


@app.patch("/api/v1/admin/feedback/{feedback_id}")
def update_feedback_status_admin(
    feedback_id: str,
    req: FeedbackStatusUpdateReq,
    _: None = Depends(_require_admin_key),
):
    new_status = req.status.strip().lower()
    if new_status not in ("open", "resolved", "ignored"):
        raise HTTPException(status_code=400, detail="Status must be open, resolved, or ignored")
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE feedback_reports SET status = %s WHERE id = %s RETURNING id",
                (new_status, feedback_id.strip()),
            )
            if not cur.fetchone():
                raise HTTPException(status_code=404, detail="Feedback report not found")
    return {"ok": True, "id": feedback_id.strip(), "status": new_status}


# ==================== 组织（集训队）、三级权限、站内邀请消息与 4 大队内榜 ====================
ORG_MAX_MEMBERS = 60
ORG_CORE_TAGS = [
    "dp",
    "greedy",
    "graphs",
    "trees",
    "data structures",
    "binary search",
    "math",
    "constructive algorithms",
    "number theory",
    "strings",
    "implementation",
    "sortings",
]


class OrgCreateReq(BaseModel):
    name: str = Field(..., min_length=2, max_length=48)
    description: str = Field(default="", max_length=200)
    is_public: bool = Field(default=True)


class OrgUpdateReq(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=48)
    description: Optional[str] = Field(default=None, max_length=200)
    is_public: Optional[bool] = Field(default=None)
    rotate_invite: bool = Field(default=False)


class OrgInviteReq(BaseModel):
    handles: List[str] = Field(..., min_length=1, max_length=20)


class OrgJoinLinkReq(BaseModel):
    invite_token: str = Field(..., min_length=6, max_length=64)


class InvitationRespondReq(BaseModel):
    action: str = Field(..., min_length=4, max_length=16)


class OrgRoleUpdateReq(BaseModel):
    role: str = Field(..., min_length=4, max_length=16)


class OrgTransferReq(BaseModel):
    target_account_id: str = Field(..., min_length=4, max_length=64)


def require_verified_account(account: Dict[str, Any] = Depends(require_account)) -> Dict[str, Any]:
    if not account.get("is_verified") or not account.get("verified_handle"):
        raise HTTPException(status_code=403, detail="请先完成 Codeforces 账号绑定认证后再操作")
    return account


def get_optional_account(authorization: Optional[str]) -> Optional[Dict[str, Any]]:
    raw = extract_bearer_token(authorization)
    if not raw:
        return None
    with get_db() as conn:
        with conn.cursor() as cur:
            return find_account_by_raw_token(cur, raw)


def _push_user_notice(
    cur,
    target_handle: str,
    kind: str,
    title: str,
    body: str = "",
    meta: Optional[Dict[str, Any]] = None,
) -> None:
    clean = str(target_handle or "").strip().lower()
    if not clean:
        return
    nid = f"ntf_{secrets.token_hex(6)}"
    cur.execute(
        """
        INSERT INTO user_notifications (id, target_handle_lower, kind, title, body, meta_json, is_read)
        VALUES (%s, %s, %s, %s, %s, %s, FALSE)
        """,
        (nid, clean, kind[:24], title[:120], body[:300], json.dumps(meta or {}, ensure_ascii=False)),
    )


def _gen_org_code(cur) -> str:
    for _ in range(15):
        code = "".join(secrets.choice(ROOM_CODE_ALPHABET) for _ in range(8))
        cur.execute("SELECT 1 FROM organizations WHERE code = %s", (code,))
        if not cur.fetchone():
            return code
    return "".join(secrets.choice(ROOM_CODE_ALPHABET) for _ in range(10))


def _resolve_org_row(cur, id_or_code: str):
    clean = str(id_or_code or "").strip()
    if not clean:
        return None
    cur.execute(
        """
        SELECT id, code, name, description, owner_account_id, invite_token, is_public,
               EXTRACT(EPOCH FROM created_at)::BIGINT
        FROM organizations
        WHERE id = %s OR UPPER(code) = UPPER(%s)
        """,
        (clean, clean),
    )
    return cur.fetchone()


def _fetch_cf_json_gzip(endpoint: str, params: Dict[str, Any], timeout: int = 16) -> Optional[Dict[str, Any]]:
    qs = urllib.parse.urlencode(params)
    url = f"https://codeforces.com/api/{endpoint}?{qs}"
    for attempt in range(2):
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": "cf-recommender-org-stats/1.0",
                "Accept": "application/json",
                "Accept-Encoding": "gzip",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read()
                if (resp.headers.get("Content-Encoding") or "").lower() == "gzip":
                    raw = gzip.decompress(raw)
                data = json.loads(raw.decode("utf-8", errors="replace"))
                if isinstance(data, dict) and data.get("status") == "OK":
                    return data
                return None
        except urllib.error.HTTPError as e:
            if e.code in (429, 502, 503, 504):
                time.sleep(1.5 * (attempt + 1))
                continue
            return None
        except Exception:
            time.sleep(0.8)
    return None


def _compute_problem_quality_points(prob_rating: int, user_rating: int) -> float:
    """近期做题质量（含金量）综合加权公式：
    1) 绝对难度因子抑制 800-1200 水题刷榜；
    2) 相对自身 Rating 挑战系数鼓励越级做难题、不歧视低分段认真冲分的队员。
    """
    if prob_rating <= 0:
        return 0.0
    if prob_rating <= 1100:
        base = 0.25
    elif prob_rating == 1200:
        base = 0.55
    else:
        base = 1.0 + (max(0.0, (prob_rating - 1400.0) / 300.0) ** 1.35)
    u_ref = max(1000.0, float(user_rating or 1200))
    rel = max(0.35, min(2.2, 1.0 + (float(prob_rating) - u_ref) / 400.0))
    return round(10.0 * base * rel, 1)


def _compute_member_snapshot(handle: str, user_info: Dict[str, Any]) -> Dict[str, Any]:
    cache_key = f"cf:org_member_snap:v1:{handle.lower()}"
    try:
        cached = redis_client.get(cache_key)
        if cached:
            parsed = json.loads(cached)
            if isinstance(parsed, dict) and parsed.get("handle"):
                # 合并最新的 user.info 基础字段
                parsed["rating"] = int(user_info.get("rating") or parsed.get("rating") or 0)
                parsed["maxRating"] = int(user_info.get("maxRating") or parsed.get("maxRating") or 0)
                parsed["rank"] = str(user_info.get("rank") or parsed.get("rank") or "unrated")
                parsed["avatar"] = str(user_info.get("titlePhoto") or user_info.get("avatar") or parsed.get("avatar") or "")
                return parsed
    except Exception:
        pass

    rating = int(user_info.get("rating") or 0)
    max_rating = int(user_info.get("maxRating") or rating)
    rank = str(user_info.get("rank") or "unrated")
    avatar = str(user_info.get("titlePhoto") or user_info.get("avatar") or "")

    st = _fetch_cf_json_gzip("user.status", {"handle": handle, "from": 1, "count": 3000}, timeout=18)
    subs = st.get("result") if (st and isinstance(st.get("result"), list)) else []

    now_sec = int(time.time())
    cut_1d = now_sec - 86400
    cut_7d = now_sec - 7 * 86400
    cut_30d = now_sec - 30 * 86400

    # 用每道题最早一次 AC 时间计入近期新增 AC，避免重复交老 AC 题刷榜
    earliest_ac: Dict[str, Dict[str, Any]] = {}
    failed_meta: Dict[str, Tuple[int, List[str], int]] = {}
    participated_contests = set()

    for sub in subs:
        if not isinstance(sub, dict):
            continue
        prob = sub.get("problem")
        if not isinstance(prob, dict):
            continue
        cid = prob.get("contestId")
        idx = prob.get("index")
        if not isinstance(cid, int) or not idx:
            continue
        pid = f"{cid}{idx}"
        p_rating = int(prob.get("rating") or 0)
        tags = prob.get("tags") if isinstance(prob.get("tags"), list) else []
        ts = int(sub.get("creationTimeSeconds") or now_sec)
        author = sub.get("author") or {}
        if 0 < cid < 100000 and author.get("participantType") in ("CONTESTANT", "OUT_OF_COMPETITION", "VIRTUAL"):
            participated_contests.add(cid)

        verdict = sub.get("verdict")
        if verdict == "OK":
            prev = earliest_ac.get(pid)
            if not prev or ts < prev["ts"]:
                url = (
                    f"https://codeforces.com/problemset/problem/{cid}/{idx}"
                    if cid < 100000
                    else f"https://codeforces.com/gym/{cid}/problem/{idx}"
                )
                earliest_ac[pid] = {
                    "id": pid,
                    "title": str(prob.get("name") or pid)[:120],
                    "rating": p_rating,
                    "tags": tags,
                    "ts": ts,
                    "url": url,
                }
        elif verdict and verdict != "COMPILATION_ERROR":
            if pid not in failed_meta:
                failed_meta[pid] = (p_rating, tags, ts)

    # 窗口统计（1d / 7d / 30d）
    def window_stats(cutoff: int) -> Dict[str, Any]:
        ac_cnt = 0
        q_score = 0.0
        rated_sum = 0
        rated_cnt = 0
        hardest: Optional[Dict[str, Any]] = None
        for item in earliest_ac.values():
            if item["ts"] < cutoff:
                continue
            ac_cnt += 1
            pr = int(item["rating"] or 0)
            if pr > 0:
                rated_sum += pr
                rated_cnt += 1
                q_score += _compute_problem_quality_points(pr, rating if rating > 0 else 1200)
                if hardest is None or pr > int(hardest["rating"]):
                    hardest = {
                        "id": item["id"],
                        "title": item["title"],
                        "rating": pr,
                        "url": item["url"],
                    }
        return {
            "count": ac_cnt,
            "quality": round(q_score, 1),
            "avg_rating": round(rated_sum / rated_cnt) if rated_cnt > 0 else 0,
            "rated_count": rated_cnt,
            "hardest": hardest,
        }

    w1 = window_stats(cut_1d)
    w7 = window_stats(cut_7d)
    w30 = window_stats(cut_30d)

    # 构造与线上完全同口径的 client_profile 并请求本机 bRPC Profile 算各专题 theta
    def decay_w(ts: int) -> float:
        days = max(0.0, (now_sec - ts) / 86400.0)
        return max(0.2, round(math.exp(-days / 240.0) * 1000.0) / 1000.0)

    solved_tag_counts: Dict[str, int] = {}
    attempted_tag_sets: Dict[str, set] = {}
    failed_only_tag_sets: Dict[str, set] = {}
    recent_tag_counts: Dict[str, int] = {}
    tag_solved_obs: Dict[str, List[List[float]]] = {}
    tag_failed_obs: Dict[str, List[List[float]]] = {}

    for pid, meta in earliest_ac.items():
        w = decay_w(meta["ts"])
        is_recent = meta["ts"] >= cut_30d
        for t in meta["tags"]:
            solved_tag_counts[t] = solved_tag_counts.get(t, 0) + 1
            attempted_tag_sets.setdefault(t, set()).add(pid)
            if is_recent:
                recent_tag_counts[t] = recent_tag_counts.get(t, 0) + 1
            if meta["rating"] > 0:
                tag_solved_obs.setdefault(t, []).append([meta["rating"], w])

    for pid, (pr, tags, ts) in failed_meta.items():
        if pid in earliest_ac:
            continue
        w = decay_w(ts)
        for t in tags:
            attempted_tag_sets.setdefault(t, set()).add(pid)
            failed_only_tag_sets.setdefault(t, set()).add(pid)
            if pr > 0:
                tag_failed_obs.setdefault(t, []).append([pr, w])

    cprof = {
        "handle": handle,
        "solved_ids": list(earliest_ac.keys()),
        "attempted_ids": [pid for pid in failed_meta.keys() if pid not in earliest_ac],
        "participated_contests": list(participated_contests),
        "solved_exact_titles": [],
        "solved_base_title_max_rating": {},
        "recent_solved_ids": [],
        "solved_tag_counts": solved_tag_counts,
        "attempted_tag_counts": {t: len(s) for t, s in attempted_tag_sets.items()},
        "failed_only_tag_counts": {t: len(s) for t, s in failed_only_tag_sets.items()},
        "recent_tag_counts": recent_tag_counts,
        "tag_solved_obs": tag_solved_obs,
        "tag_failed_obs": tag_failed_obs,
    }

    tag_thetas: Dict[str, int] = {}
    try:
        brpc_req = urllib.request.Request(
            BRPC_PROFILE_URL,
            data=json.dumps(
                {"username": handle, "rating": rating if rating > 0 else 1200, "client_profile": cprof},
                ensure_ascii=False,
            ).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(brpc_req, timeout=8) as resp:
            pres = json.loads(resp.read().decode("utf-8", errors="replace"))
            if isinstance(pres, dict) and isinstance(pres.get("tags"), list):
                for item in pres["tags"]:
                    tname = str(item.get("tag") or "")
                    th = int(item.get("theta") or 0)
                    sc = int(item.get("solved") or 0)
                    if tname and th > 0 and (tname in ORG_CORE_TAGS or sc >= 3):
                        tag_thetas[tname] = th
    except Exception:
        pass

    snap = {
        "handle": handle,
        "rating": rating,
        "maxRating": max_rating,
        "rank": rank,
        "avatar": avatar,
        "total_solved": len(earliest_ac),
        "participated_contests": len(participated_contests),
        "w1": w1,
        "w7": w7,
        "w30": w30,
        "tag_thetas": tag_thetas,
        "fetched_at": int(time.time() * 1000),
    }
    try:
        redis_client.setex(cache_key, 600, json.dumps(snap, ensure_ascii=False))
    except Exception:
        pass
    return snap


# ---- 站内消息铃铛与邀请响应 ----
@app.get("/api/v1/inbox")
def get_inbox(account: Dict[str, Any] = Depends(require_verified_account)):
    hl = account["verified_handle"].lower()
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT i.id, i.org_id, o.code, o.name, i.inviter_handle,
                       EXTRACT(EPOCH FROM i.created_at)::BIGINT,
                       (SELECT COUNT(*) FROM org_members m WHERE m.org_id = i.org_id)
                FROM org_invitations i
                JOIN organizations o ON o.id = i.org_id
                WHERE i.target_handle_lower = %s AND i.status = 'pending'
                ORDER BY i.created_at DESC
                LIMIT 30
                """,
                (hl,),
            )
            invites = [
                {
                    "id": r[0],
                    "org_id": r[1],
                    "org_code": r[2],
                    "org_name": r[3],
                    "inviter_handle": r[4],
                    "created_at": int(r[5] or 0) * 1000,
                    "member_count": int(r[6] or 0),
                }
                for r in cur.fetchall()
            ]
            cur.execute(
                """
                SELECT id, kind, title, body, meta_json, is_read,
                       EXTRACT(EPOCH FROM created_at)::BIGINT
                FROM user_notifications
                WHERE target_handle_lower = %s
                ORDER BY created_at DESC
                LIMIT 30
                """,
                (hl,),
            )
            notices = []
            unread_notices = 0
            for r in cur.fetchall():
                is_read = bool(r[5])
                if not is_read:
                    unread_notices += 1
                try:
                    meta = json.loads(r[4] or "{}")
                except Exception:
                    meta = {}
                notices.append(
                    {
                        "id": r[0],
                        "kind": r[1],
                        "title": r[2],
                        "body": r[3],
                        "meta": meta,
                        "is_read": is_read,
                        "created_at": int(r[6] or 0) * 1000,
                    }
                )
    return {
        "pending_invites": invites,
        "notifications": notices,
        "unread_count": len(invites) + unread_notices,
    }


@app.post("/api/v1/inbox/read")
def mark_inbox_read(account: Dict[str, Any] = Depends(require_verified_account)):
    hl = account["verified_handle"].lower()
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE user_notifications SET is_read = TRUE WHERE target_handle_lower = %s AND is_read = FALSE",
                (hl,),
            )
    return {"ok": True}


@app.post("/api/v1/invitations/{inv_id}/respond")
def respond_invitation(
    inv_id: str,
    req: InvitationRespondReq,
    account: Dict[str, Any] = Depends(require_verified_account),
):
    action = req.action.strip().lower()
    if action not in ("accept", "decline"):
        raise HTTPException(status_code=400, detail="action 只能是 accept 或 decline")
    hl = account["verified_handle"].lower()
    handle = account["verified_handle"]

    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT i.id, i.org_id, i.inviter_handle, i.target_handle_lower, i.status, o.code, o.name
                FROM org_invitations i
                JOIN organizations o ON o.id = i.org_id
                WHERE i.id = %s
                """,
                (inv_id.strip(),),
            )
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="邀请不存在或已被撤销")
            if str(row[3]) != hl:
                raise HTTPException(status_code=403, detail="这条邀请不是发给你的")
            if str(row[4]) != "pending":
                raise HTTPException(status_code=400, detail="这条邀请已经处理过了")

            org_id, inviter_handle, org_code, org_name = row[1], row[2], row[5], row[6]
            if action == "accept":
                cur.execute("SELECT COUNT(*) FROM org_members WHERE org_id = %s", (org_id,))
                if int(cur.fetchone()[0]) >= ORG_MAX_MEMBERS:
                    raise HTTPException(status_code=400, detail=f"组织人数已达上限（{ORG_MAX_MEMBERS} 人）")
                cur.execute(
                    """
                    INSERT INTO org_members (org_id, account_id, cf_handle, role)
                    VALUES (%s, %s, %s, 'member')
                    ON CONFLICT (org_id, account_id) DO UPDATE SET cf_handle = EXCLUDED.cf_handle
                    """,
                    (org_id, account["id"], handle),
                )
                cur.execute(
                    """
                    UPDATE org_invitations
                    SET status = 'accepted', responded_at = NOW()
                    WHERE org_id = %s AND target_handle_lower = %s AND status = 'pending'
                    """,
                    (org_id, hl),
                )
                _push_user_notice(
                    cur,
                    inviter_handle,
                    "invite_accepted",
                    f"{handle} 已加入「{org_name}」",
                    "对方同意了你的组织邀请，刷新战况即可计入排行榜。",
                    {"org_id": org_id, "org_code": org_code},
                )
                return {"ok": True, "status": "accepted", "org_id": org_id, "org_code": org_code, "org_name": org_name}

            cur.execute(
                "UPDATE org_invitations SET status = 'declined', responded_at = NOW() WHERE id = %s",
                (inv_id.strip(),),
            )
            return {"ok": True, "status": "declined", "org_id": org_id, "org_code": org_code}


# ---- 组织 CRUD、成员权限与邀人 ----
@app.get("/api/v1/orgs")
def list_my_orgs(account: Dict[str, Any] = Depends(require_verified_account)):
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT o.id, o.code, o.name, o.description, o.is_public, m.role,
                       (SELECT COUNT(*) FROM org_members mm WHERE mm.org_id = o.id) AS member_count,
                       EXTRACT(EPOCH FROM o.created_at)::BIGINT,
                       EXTRACT(EPOCH FROM s.refreshed_at)::BIGINT
                FROM org_members m
                JOIN organizations o ON o.id = m.org_id
                LEFT JOIN org_stats_cache s ON s.org_id = o.id
                WHERE m.account_id = %s
                ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, o.created_at DESC
                """,
                (account["id"],),
            )
            rows = cur.fetchall()
    return {
        "orgs": [
            {
                "id": r[0],
                "code": r[1],
                "name": r[2],
                "description": r[3],
                "is_public": bool(r[4]),
                "my_role": r[5],
                "member_count": int(r[6] or 0),
                "created_at": int(r[7] or 0) * 1000,
                "refreshed_at": int(r[8] or 0) * 1000 if r[8] else 0,
            }
            for r in rows
        ]
    }


@app.post("/api/v1/orgs")
def create_org(req: OrgCreateReq, account: Dict[str, Any] = Depends(require_verified_account)):
    clean_name = req.name.strip()
    if len(clean_name) < 2:
        raise HTTPException(status_code=400, detail="组织名称至少需要 2 个字")
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM organizations WHERE owner_account_id = %s", (account["id"],))
            if int(cur.fetchone()[0]) >= 10:
                raise HTTPException(status_code=400, detail="每个账号最多创建 10 个组织")
            org_id = f"org_{secrets.token_hex(6)}"
            code = _gen_org_code(cur)
            inv_tok = secrets.token_urlsafe(12)
            cur.execute(
                """
                INSERT INTO organizations (id, code, name, description, owner_account_id, invite_token, is_public)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                """,
                (org_id, code, clean_name, req.description.strip()[:200], account["id"], inv_tok, bool(req.is_public)),
            )
            cur.execute(
                """
                INSERT INTO org_members (org_id, account_id, cf_handle, role)
                VALUES (%s, %s, %s, 'owner')
                """,
                (org_id, account["id"], account["verified_handle"]),
            )
    return {
        "ok": True,
        "org": {
            "id": org_id,
            "code": code,
            "name": clean_name,
            "description": req.description.strip()[:200],
            "is_public": bool(req.is_public),
            "invite_token": inv_tok,
            "my_role": "owner",
        },
    }


@app.get("/api/v1/orgs/{id_or_code}")
def get_org_detail(
    id_or_code: str,
    invite: str = "",
    authorization: Optional[str] = Header(default=None),
):
    caller = get_optional_account(authorization)
    with get_db() as conn:
        with conn.cursor() as cur:
            row = _resolve_org_row(cur, id_or_code)
            if not row:
                raise HTTPException(status_code=404, detail="组织不存在或已解散")
            org_id, code, name, desc, owner_id, inv_tok, is_public, created_ts = row

            my_role = "none"
            if caller:
                cur.execute(
                    "SELECT role FROM org_members WHERE org_id = %s AND account_id = %s",
                    (org_id, caller["id"]),
                )
                mr = cur.fetchone()
                if mr:
                    my_role = str(mr[0])

            invite_valid = bool(invite and secrets.compare_digest(invite.strip(), inv_tok))
            if not is_public and my_role == "none" and not invite_valid:
                raise HTTPException(status_code=403, detail="该组织为私密组织，需要成员身份或有效邀请链接才能查看")

            cur.execute(
                """
                SELECT account_id, cf_handle, role, EXTRACT(EPOCH FROM joined_at)::BIGINT
                FROM org_members
                WHERE org_id = %s
                ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, joined_at ASC
                """,
                (org_id,),
            )
            members = [
                {
                    "account_id": r[0],
                    "cf_handle": r[1],
                    "role": r[2],
                    "joined_at": int(r[3] or 0) * 1000,
                }
                for r in cur.fetchall()
            ]

            pending_invites: List[Dict[str, Any]] = []
            if my_role in ("owner", "admin"):
                cur.execute(
                    """
                    SELECT id, target_handle, inviter_handle, EXTRACT(EPOCH FROM created_at)::BIGINT
                    FROM org_invitations
                    WHERE org_id = %s AND status = 'pending'
                    ORDER BY created_at DESC
                    LIMIT 50
                    """,
                    (org_id,),
                )
                pending_invites = [
                    {
                        "id": r[0],
                        "target_handle": r[1],
                        "inviter_handle": r[2],
                        "created_at": int(r[3] or 0) * 1000,
                    }
                    for r in cur.fetchall()
                ]

            cur.execute(
                "SELECT payload_json, EXTRACT(EPOCH FROM refreshed_at)::BIGINT FROM org_stats_cache WHERE org_id = %s",
                (org_id,),
            )
            srow = cur.fetchone()
            stats_payload = None
            refreshed_at_ms = 0
            if srow:
                try:
                    stats_payload = json.loads(srow[0] or "{}")
                except Exception:
                    stats_payload = None
                refreshed_at_ms = int(srow[1] or 0) * 1000

    return {
        "org": {
            "id": org_id,
            "code": code,
            "name": name,
            "description": desc,
            "is_public": bool(is_public),
            "my_role": my_role,
            "invite_token": inv_tok if my_role in ("owner", "admin") else "",
            "invite_valid": invite_valid,
            "created_at": int(created_ts or 0) * 1000,
        },
        "members": members,
        "pending_invites": pending_invites,
        "stats": stats_payload,
        "refreshed_at": refreshed_at_ms,
    }


@app.patch("/api/v1/orgs/{org_id}")
def update_org(
    org_id: str,
    req: OrgUpdateReq,
    account: Dict[str, Any] = Depends(require_verified_account),
):
    with get_db() as conn:
        with conn.cursor() as cur:
            row = _resolve_org_row(cur, org_id)
            if not row:
                raise HTTPException(status_code=404, detail="组织不存在")
            real_id, code, name, desc, owner_id, inv_tok, is_public, _ = row
            if owner_id != account["id"]:
                raise HTTPException(status_code=403, detail="只有创建者可以修改组织设置")
            new_name = req.name.strip() if req.name is not None else name
            if len(new_name) < 2:
                raise HTTPException(status_code=400, detail="组织名称至少 2 个字")
            new_desc = req.description.strip()[:200] if req.description is not None else desc
            new_pub = bool(req.is_public) if req.is_public is not None else bool(is_public)
            new_tok = secrets.token_urlsafe(12) if req.rotate_invite else inv_tok
            cur.execute(
                """
                UPDATE organizations
                SET name = %s, description = %s, is_public = %s, invite_token = %s, updated_at = NOW()
                WHERE id = %s
                """,
                (new_name, new_desc, new_pub, new_tok, real_id),
            )
    return {"ok": True, "id": real_id, "code": code, "name": new_name, "description": new_desc, "is_public": new_pub, "invite_token": new_tok}


@app.delete("/api/v1/orgs/{org_id}")
def delete_org(org_id: str, account: Dict[str, Any] = Depends(require_verified_account)):
    with get_db() as conn:
        with conn.cursor() as cur:
            row = _resolve_org_row(cur, org_id)
            if not row:
                raise HTTPException(status_code=404, detail="组织不存在")
            if row[4] != account["id"]:
                raise HTTPException(status_code=403, detail="只有创建者可以解散组织")
            cur.execute("DELETE FROM organizations WHERE id = %s", (row[0],))
    return {"ok": True}


@app.post("/api/v1/orgs/{id_or_code}/join-by-link")
def join_org_by_link(
    id_or_code: str,
    req: OrgJoinLinkReq,
    account: Dict[str, Any] = Depends(require_verified_account),
):
    handle = account["verified_handle"]
    hl = handle.lower()
    with get_db() as conn:
        with conn.cursor() as cur:
            row = _resolve_org_row(cur, id_or_code)
            if not row:
                raise HTTPException(status_code=404, detail="组织不存在或已解散")
            org_id, code, name, _, _, inv_tok, _, _ = row
            if not secrets.compare_digest(req.invite_token.strip(), inv_tok):
                raise HTTPException(status_code=403, detail="邀请链接已失效，请联系管理员获取新链接")
            cur.execute("SELECT role FROM org_members WHERE org_id = %s AND account_id = %s", (org_id, account["id"]))
            if cur.fetchone():
                return {"ok": True, "already_member": True, "org_id": org_id, "org_code": code, "org_name": name}
            cur.execute("SELECT COUNT(*) FROM org_members WHERE org_id = %s", (org_id,))
            if int(cur.fetchone()[0]) >= ORG_MAX_MEMBERS:
                raise HTTPException(status_code=400, detail=f"组织人数已达上限（{ORG_MAX_MEMBERS} 人）")
            cur.execute(
                "INSERT INTO org_members (org_id, account_id, cf_handle, role) VALUES (%s, %s, %s, 'member')",
                (org_id, account["id"], handle),
            )
            cur.execute(
                """
                UPDATE org_invitations
                SET status = 'accepted', responded_at = NOW()
                WHERE org_id = %s AND target_handle_lower = %s AND status = 'pending'
                """,
                (org_id, hl),
            )
    return {"ok": True, "already_member": False, "org_id": org_id, "org_code": code, "org_name": name}


@app.post("/api/v1/orgs/{org_id}/invite")
def invite_org_members(
    org_id: str,
    req: OrgInviteReq,
    account: Dict[str, Any] = Depends(require_verified_account),
):
    raw_handles = []
    seen = set()
    for h in req.handles[:20]:
        clean = str(h or "").strip()
        if clean and HANDLE_RE.match(clean) and clean.lower() not in seen:
            seen.add(clean.lower())
            raw_handles.append(clean)
    if not raw_handles:
        raise HTTPException(status_code=400, detail="请输入至少一个有效的 CF 用户名")

    with get_db() as conn:
        with conn.cursor() as cur:
            row = _resolve_org_row(cur, org_id)
            if not row:
                raise HTTPException(status_code=404, detail="组织不存在")
            real_id, code, org_name = row[0], row[1], row[2]
            cur.execute(
                "SELECT role FROM org_members WHERE org_id = %s AND account_id = %s",
                (real_id, account["id"]),
            )
            mr = cur.fetchone()
            if not mr or str(mr[0]) not in ("owner", "admin"):
                raise HTTPException(status_code=403, detail="只有创建者或管理员可以发送邀请")

            cur.execute("SELECT LOWER(cf_handle) FROM org_members WHERE org_id = %s", (real_id,))
            existing_members = {str(r[0]) for r in cur.fetchall()}
            cur.execute(
                "SELECT target_handle_lower FROM org_invitations WHERE org_id = %s AND status = 'pending'",
                (real_id,),
            )
            existing_pending = {str(r[0]) for r in cur.fetchall()}

    # 校验 CF 用户名真实存在并拿到规范大小写
    valid_map: Dict[str, str] = {}
    not_found: List[str] = []
    if len(raw_handles) == 1:
        info = _fetch_cf_json_gzip("user.info", {"handles": raw_handles[0]}, timeout=10)
        if info and info.get("result"):
            u = info["result"][0]
            valid_map[str(u["handle"]).lower()] = str(u["handle"])
        else:
            not_found.append(raw_handles[0])
    else:
        # 逐个兜底避免一个错名导致批量全失败
        batch = _fetch_cf_json_gzip("user.info", {"handles": ";".join(raw_handles)}, timeout=12)
        if batch and isinstance(batch.get("result"), list):
            for u in batch["result"]:
                if isinstance(u, dict) and u.get("handle"):
                    valid_map[str(u["handle"]).lower()] = str(u["handle"])
        else:
            for h in raw_handles:
                single = _fetch_cf_json_gzip("user.info", {"handles": h}, timeout=8)
                if single and single.get("result"):
                    u = single["result"][0]
                    valid_map[str(u["handle"]).lower()] = str(u["handle"])
                else:
                    not_found.append(h)

    invited: List[str] = []
    already_member: List[str] = []
    already_invited: List[str] = []

    with get_db() as conn:
        with conn.cursor() as cur:
            for h in raw_handles:
                hl = h.lower()
                if hl not in valid_map:
                    if h not in not_found:
                        not_found.append(h)
                    continue
                canonical = valid_map[hl]
                if hl in existing_members:
                    already_member.append(canonical)
                    continue
                if hl in existing_pending:
                    already_invited.append(canonical)
                    continue
                inv_id = f"inv_{secrets.token_hex(6)}"
                cur.execute(
                    """
                    INSERT INTO org_invitations
                        (id, org_id, inviter_account_id, inviter_handle, target_handle, target_handle_lower, status)
                    VALUES (%s, %s, %s, %s, %s, %s, 'pending')
                    """,
                    (inv_id, real_id, account["id"], account["verified_handle"], canonical, hl),
                )
                existing_pending.add(hl)
                invited.append(canonical)

    return {
        "ok": True,
        "org_id": real_id,
        "org_code": code,
        "org_name": org_name,
        "invited": invited,
        "already_member": already_member,
        "already_invited": already_invited,
        "not_found": not_found,
    }


@app.delete("/api/v1/orgs/{org_id}/invitations/{inv_id}")
def cancel_org_invitation(
    org_id: str,
    inv_id: str,
    account: Dict[str, Any] = Depends(require_verified_account),
):
    with get_db() as conn:
        with conn.cursor() as cur:
            row = _resolve_org_row(cur, org_id)
            if not row:
                raise HTTPException(status_code=404, detail="组织不存在")
            real_id = row[0]
            cur.execute("SELECT role FROM org_members WHERE org_id = %s AND account_id = %s", (real_id, account["id"]))
            mr = cur.fetchone()
            if not mr or str(mr[0]) not in ("owner", "admin"):
                raise HTTPException(status_code=403, detail="无权限撤销邀请")
            cur.execute(
                "UPDATE org_invitations SET status = 'cancelled', responded_at = NOW() WHERE id = %s AND org_id = %s AND status = 'pending'",
                (inv_id.strip(), real_id),
            )
    return {"ok": True}


@app.patch("/api/v1/orgs/{org_id}/members/{target_account_id}")
def update_org_member_role(
    org_id: str,
    target_account_id: str,
    req: OrgRoleUpdateReq,
    account: Dict[str, Any] = Depends(require_verified_account),
):
    new_role = req.role.strip().lower()
    if new_role not in ("admin", "member"):
        raise HTTPException(status_code=400, detail="角色只能设为 admin 或 member")
    with get_db() as conn:
        with conn.cursor() as cur:
            row = _resolve_org_row(cur, org_id)
            if not row:
                raise HTTPException(status_code=404, detail="组织不存在")
            real_id, org_code, org_name, _, owner_id = row[0], row[1], row[2], row[3], row[4]
            if owner_id != account["id"]:
                raise HTTPException(status_code=403, detail="只有创建者可以任免管理员")
            if target_account_id == owner_id:
                raise HTTPException(status_code=400, detail="不能修改创建者自身角色")
            cur.execute(
                "SELECT cf_handle, role FROM org_members WHERE org_id = %s AND account_id = %s",
                (real_id, target_account_id),
            )
            tr = cur.fetchone()
            if not tr:
                raise HTTPException(status_code=404, detail="该成员不在组织中")
            target_handle = str(tr[0])
            cur.execute(
                "UPDATE org_members SET role = %s WHERE org_id = %s AND account_id = %s",
                (new_role, real_id, target_account_id),
            )
            role_zh = "管理员" if new_role == "admin" else "普通成员"
            _push_user_notice(
                cur,
                target_handle,
                "role_changed",
                f"你在「{org_name}」的身份已变更为{role_zh}",
                f"由创建者 {account['verified_handle']} 操作。",
                {"org_id": real_id, "org_code": org_code},
            )
    return {"ok": True, "account_id": target_account_id, "role": new_role}


@app.delete("/api/v1/orgs/{org_id}/members/{target_account_id}")
def remove_or_leave_org(
    org_id: str,
    target_account_id: str,
    account: Dict[str, Any] = Depends(require_verified_account),
):
    with get_db() as conn:
        with conn.cursor() as cur:
            row = _resolve_org_row(cur, org_id)
            if not row:
                raise HTTPException(status_code=404, detail="组织不存在")
            real_id, org_code, org_name = row[0], row[1], row[2]
            cur.execute("SELECT role FROM org_members WHERE org_id = %s AND account_id = %s", (real_id, account["id"]))
            my_row = cur.fetchone()
            if not my_row:
                raise HTTPException(status_code=403, detail="你不在该组织中")
            my_role = str(my_row[0])

            cur.execute(
                "SELECT cf_handle, role FROM org_members WHERE org_id = %s AND account_id = %s",
                (real_id, target_account_id),
            )
            target_row = cur.fetchone()
            if not target_row:
                raise HTTPException(status_code=404, detail="成员不存在")
            target_handle, target_role = str(target_row[0]), str(target_row[1])

            if target_account_id == account["id"]:
                if my_role == "owner":
                    raise HTTPException(status_code=400, detail="创建者不能直接退群，请先转让创建者或解散组织")
            else:
                if my_role == "owner":
                    if target_role == "owner":
                        raise HTTPException(status_code=400, detail="无法移出创建者")
                elif my_role == "admin":
                    if target_role != "member":
                        raise HTTPException(status_code=403, detail="管理员只能移出普通成员")
                else:
                    raise HTTPException(status_code=403, detail="普通成员无权限移出他人")
                _push_user_notice(
                    cur,
                    target_handle,
                    "removed",
                    f"你已被移出「{org_name}」",
                    f"由 {account['verified_handle']} 操作。",
                    {"org_id": real_id, "org_code": org_code},
                )

            cur.execute(
                "DELETE FROM org_members WHERE org_id = %s AND account_id = %s",
                (real_id, target_account_id),
            )
    return {"ok": True}


@app.post("/api/v1/orgs/{org_id}/transfer")
def transfer_org_owner(
    org_id: str,
    req: OrgTransferReq,
    account: Dict[str, Any] = Depends(require_verified_account),
):
    with get_db() as conn:
        with conn.cursor() as cur:
            row = _resolve_org_row(cur, org_id)
            if not row:
                raise HTTPException(status_code=404, detail="组织不存在")
            real_id, org_code, org_name, _, owner_id = row[0], row[1], row[2], row[3], row[4]
            if owner_id != account["id"]:
                raise HTTPException(status_code=403, detail="只有创建者可以转让组织")
            if req.target_account_id == owner_id:
                raise HTTPException(status_code=400, detail="目标成员已经是创建者")
            cur.execute(
                "SELECT cf_handle FROM org_members WHERE org_id = %s AND account_id = %s",
                (real_id, req.target_account_id),
            )
            tr = cur.fetchone()
            if not tr:
                raise HTTPException(status_code=404, detail="目标成员不在组织中")
            target_handle = str(tr[0])
            cur.execute("UPDATE organizations SET owner_account_id = %s, updated_at = NOW() WHERE id = %s", (req.target_account_id, real_id))
            cur.execute("UPDATE org_members SET role = 'admin' WHERE org_id = %s AND account_id = %s", (real_id, owner_id))
            cur.execute("UPDATE org_members SET role = 'owner' WHERE org_id = %s AND account_id = %s", (real_id, req.target_account_id))
            _push_user_notice(
                cur,
                target_handle,
                "role_changed",
                f"你已成为「{org_name}」的新创建者",
                f"由原创建者 {account['verified_handle']} 转让给你。",
                {"org_id": real_id, "org_code": org_code},
            )
    return {"ok": True}


# ---- 组织排行榜全队战况刷新（支持缓存与限流防滥刷） ----
@app.post("/api/v1/orgs/{id_or_code}/refresh")
def refresh_org_stats(
    id_or_code: str,
    authorization: Optional[str] = Header(default=None),
):
    caller = get_optional_account(authorization)
    with get_db() as conn:
        with conn.cursor() as cur:
            row = _resolve_org_row(cur, id_or_code)
            if not row:
                raise HTTPException(status_code=404, detail="组织不存在")
            org_id, code, name, _, _, _, is_public, _ = row

            my_role = "none"
            if caller:
                cur.execute("SELECT role FROM org_members WHERE org_id = %s AND account_id = %s", (org_id, caller["id"]))
                mr = cur.fetchone()
                if mr:
                    my_role = str(mr[0])
            if not is_public and my_role == "none":
                raise HTTPException(status_code=403, detail="无权限刷新该私密组织")

            cur.execute(
                """
                SELECT account_id, cf_handle, role
                FROM org_members
                WHERE org_id = %s
                ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, joined_at ASC
                LIMIT %s
                """,
                (org_id, ORG_MAX_MEMBERS),
            )
            members = [(str(r[0]), str(r[1]), str(r[2])) for r in cur.fetchall()]

            # 防连点：成员 45 秒冷却，游客 10 分钟冷却；但如果缓存里缺新入群成员，立即放行补拉
            cur.execute("SELECT payload_json, EXTRACT(EPOCH FROM refreshed_at)::BIGINT FROM org_stats_cache WHERE org_id = %s", (org_id,))
            cached_row = cur.fetchone()
            now_sec = int(time.time())
            if cached_row and cached_row[1]:
                age = now_sec - int(cached_row[1])
                cooldown = 45 if my_role != "none" else 600
                if age < cooldown:
                    try:
                        parsed_cache = json.loads(cached_row[0] or "{}")
                        cached_handles = {
                            str(m.get("handle") or "").lower()
                            for m in (parsed_cache.get("members") or [])
                            if isinstance(m, dict)
                        }
                        all_covered = all(m[1].lower() in cached_handles for m in members)
                        if all_covered:
                            return {
                                "ok": True,
                                "cached": True,
                                "cooldown_left": cooldown - age,
                                "stats": parsed_cache,
                                "refreshed_at": int(cached_row[1]) * 1000,
                            }
                    except Exception:
                        pass

    if not members:
        return {"ok": True, "cached": False, "stats": {"members": [], "refreshed_at": int(time.time() * 1000)}, "refreshed_at": int(time.time() * 1000)}

    # 1 次批量拉取全队 user.info
    info_map: Dict[str, Dict[str, Any]] = {}
    batch_info = _fetch_cf_json_gzip("user.info", {"handles": ";".join(m[1] for m in members)}, timeout=14)
    if batch_info and isinstance(batch_info.get("result"), list):
        for u in batch_info["result"]:
            if isinstance(u, dict) and u.get("handle"):
                info_map[str(u["handle"]).lower()] = u

    member_stats: List[Dict[str, Any]] = []
    for idx, (acc_id, handle, role) in enumerate(members):
        uinfo = info_map.get(handle.lower()) or {"handle": handle}
        snap = _compute_member_snapshot(handle, uinfo)
        snap["account_id"] = acc_id
        snap["role"] = role
        member_stats.append(snap)
        if idx + 1 < len(members):
            time.sleep(0.18)

    now_ms = int(time.time() * 1000)
    payload = {
        "org_id": org_id,
        "org_code": code,
        "org_name": name,
        "member_count": len(member_stats),
        "members": member_stats,
        "refreshed_at": now_ms,
    }
    payload_json = json.dumps(payload, ensure_ascii=False)
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO org_stats_cache (org_id, payload_json, refreshed_at)
                VALUES (%s, %s, NOW())
                ON CONFLICT (org_id) DO UPDATE SET
                    payload_json = EXCLUDED.payload_json,
                    refreshed_at = NOW()
                """,
                (org_id, payload_json),
            )

    return {"ok": True, "cached": False, "stats": payload, "refreshed_at": now_ms}
