import asyncio
import base64
import gzip
import hashlib
import hmac
import json
import math
import os
import random
import re
import secrets
import string
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional, Tuple

import psycopg
import redis
from fastapi import Body, Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

_CLOUD_API_DIR = os.path.dirname(os.path.abspath(__file__))
if _CLOUD_API_DIR not in sys.path:
    sys.path.insert(0, _CLOUD_API_DIR)

from cf_gateway import acquire_cf_api_slot
from db import close_pool, get_db as _pooled_get_db, get_db_tx as _pooled_get_db_tx, pool_stats
from duel_events import iter_duel_sse_events, publish_duel_update
from experiments import (
    DEFAULT_EXPERIMENT_ID,
    attribute_delayed_ac,
    compute_experiment_summary,
    ensure_experiments_schema,
    log_impressions,
    log_interaction_event,
)
from fsrs import (
    MASTERY_GRADES,
    STUCK_TAG_CATALOG,
    compute_card_fsrs_view,
    ensure_fsrs_schema,
    fsrs_review_step,
    init_fsrs_from_mastery,
    parse_json_list,
)
from planner import (
    TARGET_TIERS,
    analyze_roi_weaknesses,
    build_structured_plan,
    ensure_planner_schema,
    resolve_target_tier,
    sync_plan_progress,
)
from security import enforce_rate_limit, get_client_ip, parse_cors_origins, resolve_api_key_secret

APP_ENV = (os.getenv("APP_ENV", "prod") or "prod").strip().lower()
DATABASE_URL = os.getenv("DATABASE_URL", "")
REDIS_URL = os.getenv("REDIS_URL", "redis://127.0.0.1:6379/0")
BRPC_PROFILE_URL = os.getenv("BRPC_PROFILE_URL", "http://127.0.0.1/HttpService/Profile")
BRPC_BASE_URL = (
    os.getenv("BRPC_BASE_URL", "").strip().rstrip("/")
    or (BRPC_PROFILE_URL.rsplit("/HttpService/", 1)[0].rstrip("/") + "/HttpService")
)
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
API_KEY_ENC_SECRET = resolve_api_key_secret(DATABASE_URL)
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
    return _pooled_get_db(DATABASE_URL)


def get_db_tx():
    return _pooled_get_db_tx(DATABASE_URL)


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

                CREATE TABLE IF NOT EXISTS duels (
                    id TEXT PRIMARY KEY,
                    code TEXT UNIQUE NOT NULL,
                    status TEXT NOT NULL DEFAULT 'pending',
                    creator_account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                    creator_handle TEXT NOT NULL,
                    creator_handle_lower TEXT NOT NULL,
                    creator_avatar TEXT NOT NULL DEFAULT '',
                    creator_cf_rating INT NOT NULL DEFAULT 0,
                    opponent_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
                    opponent_handle TEXT NOT NULL DEFAULT '',
                    opponent_handle_lower TEXT NOT NULL DEFAULT '',
                    opponent_avatar TEXT NOT NULL DEFAULT '',
                    opponent_cf_rating INT NOT NULL DEFAULT 0,
                    is_open_invite BOOLEAN NOT NULL DEFAULT FALSE,
                    problem_count INT NOT NULL DEFAULT 4,
                    duration_min INT NOT NULL DEFAULT 45,
                    rating_min INT NOT NULL DEFAULT 1400,
                    rating_max INT NOT NULL DEFAULT 2000,
                    tag_filter TEXT NOT NULL DEFAULT '',
                    min_contest_id INT NOT NULL DEFAULT 1200,
                    problems_json TEXT NOT NULL DEFAULT '[]',
                    standings_json TEXT NOT NULL DEFAULT '{}',
                    winner_side TEXT NOT NULL DEFAULT '',
                    finish_reason TEXT NOT NULL DEFAULT '',
                    creator_solved INT NOT NULL DEFAULT 0,
                    creator_penalty INT NOT NULL DEFAULT 0,
                    opponent_solved INT NOT NULL DEFAULT 0,
                    opponent_penalty INT NOT NULL DEFAULT 0,
                    creator_elo_before INT NOT NULL DEFAULT 1400,
                    creator_elo_after INT NOT NULL DEFAULT 1400,
                    opponent_elo_before INT NOT NULL DEFAULT 1400,
                    opponent_elo_after INT NOT NULL DEFAULT 1400,
                    creator_perf INT NOT NULL DEFAULT 0,
                    opponent_perf INT NOT NULL DEFAULT 0,
                    elo_settled BOOLEAN NOT NULL DEFAULT FALSE,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    started_at TIMESTAMPTZ,
                    ended_at TIMESTAMPTZ,
                    last_polled_at TIMESTAMPTZ
                );

                ALTER TABLE duels ADD COLUMN IF NOT EXISTS creator_perf INT NOT NULL DEFAULT 0;
                ALTER TABLE duels ADD COLUMN IF NOT EXISTS opponent_perf INT NOT NULL DEFAULT 0;
                ALTER TABLE duels ALTER COLUMN creator_elo_before SET DEFAULT 1400;
                ALTER TABLE duels ALTER COLUMN creator_elo_after SET DEFAULT 1400;
                ALTER TABLE duels ALTER COLUMN opponent_elo_before SET DEFAULT 1400;
                ALTER TABLE duels ALTER COLUMN opponent_elo_after SET DEFAULT 1400;

                CREATE INDEX IF NOT EXISTS idx_duels_creator_lower
                    ON duels (creator_handle_lower, created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_duels_opponent_lower
                    ON duels (opponent_handle_lower, created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_duels_status
                    ON duels (status, created_at DESC);

                CREATE TABLE IF NOT EXISTS duel_ratings (
                    handle_lower TEXT PRIMARY KEY,
                    handle TEXT NOT NULL,
                    avatar TEXT NOT NULL DEFAULT '',
                    cf_rating INT NOT NULL DEFAULT 0,
                    elo INT NOT NULL DEFAULT 1400,
                    peak_elo INT NOT NULL DEFAULT 1400,
                    wins INT NOT NULL DEFAULT 0,
                    losses INT NOT NULL DEFAULT 0,
                    draws INT NOT NULL DEFAULT 0,
                    streak INT NOT NULL DEFAULT 0,
                    best_streak INT NOT NULL DEFAULT 0,
                    total_solved INT NOT NULL DEFAULT 0,
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );

                ALTER TABLE duel_ratings ALTER COLUMN elo SET DEFAULT 1400;
                ALTER TABLE duel_ratings ALTER COLUMN peak_elo SET DEFAULT 1400;

                CREATE INDEX IF NOT EXISTS idx_duel_ratings_elo
                    ON duel_ratings (elo DESC, wins DESC);
                """
            )
            ensure_fsrs_schema(cur)
            ensure_planner_schema(cur)
            ensure_experiments_schema(cur)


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
    acquire_cf_api_slot(redis_client)
    qs = urllib.parse.urlencode(params)
    url = f"https://codeforces.com/api/{endpoint}?{qs}"
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "cf-recommender-cloud-api/1.2",
            "Accept": "application/json",
            "Accept-Encoding": "gzip",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw_bytes = resp.read()
            if (resp.headers.get("Content-Encoding") or "").lower() == "gzip":
                raw_bytes = gzip.decompress(raw_bytes)
            raw = raw_bytes.decode("utf-8", errors="replace")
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
    try:
        yield
    finally:
        close_pool()


app = FastAPI(
    title="cf-recommender Cloud API",
    version="1.2.0",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=parse_cors_origins(),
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
    mastery_grade: Optional[str] = Field(default=None, max_length=24)
    stuck_tags: Optional[List[str]] = Field(default=None, max_length=8)


class FsrsMetaReq(BaseModel):
    mastery_grade: str = Field(default="todo", max_length=24)
    stuck_tags: List[str] = Field(default_factory=list, max_length=8)
    note: Optional[str] = Field(default=None, max_length=2000)


class FsrsVariantReq(BaseModel):
    username: str = Field(default="", max_length=64)
    rating: int = Field(default=1400, ge=800, le=3500)
    exclude_ids: List[str] = Field(default_factory=list, max_length=120)
    client_profile: Optional[Dict[str, Any]] = Field(default=None)


class FsrsReviewReq(BaseModel):
    rating: int = Field(..., ge=1, le=4)
    variant_problem_id: str = Field(default="", max_length=32)
    stuck_tags: Optional[List[str]] = Field(default=None, max_length=8)
    note: Optional[str] = Field(default=None, max_length=2000)


class PlannerGenerateReq(BaseModel):
    cf_handle: str = Field(default="", max_length=64)
    current_rating: int = Field(default=1200, ge=800, le=4000)
    target_tier_key: str = Field(default="", max_length=32)
    duration_days: int = Field(default=7, ge=7, le=14)
    client_profile: Optional[Dict[str, Any]] = Field(default=None)


class PlannerSyncReq(BaseModel):
    solved_ids: Optional[List[str]] = Field(default=None, max_length=5000)


class ExpImpressionsReq(BaseModel):
    request_id: str = Field(..., min_length=4, max_length=80)
    experiment_id: str = Field(default=DEFAULT_EXPERIMENT_ID, max_length=64)
    bucket: str = Field(default="B", max_length=16)
    cf_handle: str = Field(default="", max_length=64)
    items: List[Dict[str, Any]] = Field(default_factory=list, max_length=25)


class ExpEventReq(BaseModel):
    event_type: str = Field(..., min_length=3, max_length=16)
    problem_id: str = Field(..., min_length=2, max_length=32)
    request_id: str = Field(default="", max_length=80)
    cf_handle: str = Field(default="", max_length=64)


class ExpAttributeReq(BaseModel):
    cf_handle: str = Field(default="", max_length=64)
    solved_timestamps: Optional[Dict[str, int]] = Field(default=None)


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
    return {
        "status": "ok",
        "env": APP_ENV,
        "postgres": True,
        "redis": bool(pong),
        "db_pool": pool_stats(),
    }


AVATAR_CACHE_DIR = os.getenv("AVATAR_CACHE_DIR", "/tmp/cf_avatar_cache")
AVATAR_CACHE_TTL_SEC = 24 * 3600


@app.get("/api/v1/cf-avatar")
def proxy_cf_avatar(url: str = ""):
    raw = url.strip()
    if raw.startswith("//"):
        raw = "https:" + raw
    parsed = urllib.parse.urlparse(raw)
    if parsed.scheme not in ("http", "https") or parsed.netloc.lower() != "userpic.codeforces.org":
        raise HTTPException(status_code=400, detail="Only userpic.codeforces.org avatars are allowed")

    key_hash = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]
    bin_path = os.path.join(AVATAR_CACHE_DIR, f"{key_hash}.bin")
    meta_path = os.path.join(AVATAR_CACHE_DIR, f"{key_hash}.meta")
    try:
        if os.path.exists(bin_path) and os.path.exists(meta_path):
            age = time.time() - os.path.getmtime(bin_path)
            if age < AVATAR_CACHE_TTL_SEC:
                with open(meta_path, "r", encoding="utf-8") as mf:
                    cached_ctype = mf.read().strip() or "image/jpeg"
                with open(bin_path, "rb") as bf:
                    cached_data = bf.read()
                if cached_data:
                    return Response(
                        content=cached_data,
                        media_type=cached_ctype,
                        headers={"Cache-Control": "public, max-age=86400", "X-Avatar-Cache": "HIT"},
                    )
    except Exception:
        pass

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

    try:
        os.makedirs(AVATAR_CACHE_DIR, exist_ok=True)
        tmp_bin = f"{bin_path}.{secrets.token_hex(4)}.tmp"
        with open(tmp_bin, "wb") as bf:
            bf.write(data)
        os.replace(tmp_bin, bin_path)
        with open(meta_path, "w", encoding="utf-8") as mf:
            mf.write(ctype)
    except Exception:
        pass

    return Response(
        content=data,
        media_type=ctype,
        headers={"Cache-Control": "public, max-age=86400", "X-Avatar-Cache": "MISS"},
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
def auth_login_key(req: AuthLoginKeyReq, request: Request):
    """使用账号专属 API Key (cfk_...) 或有效设备密钥登录，签发独立会话 Token。"""
    enforce_rate_limit(
        redis_client,
        "auth_login_key",
        get_client_ip(request),
        limit=15,
        window_sec=300,
        detail="密钥登录尝试过于频繁，请 5 分钟后再试",
    )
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
def cf_auth_challenge(req: CfChallengeReq, request: Request):
    enforce_rate_limit(
        redis_client,
        "cf_auth_challenge",
        get_client_ip(request),
        limit=12,
        window_sec=600,
        detail="发起验证过于频繁，请稍后再试",
    )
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


# ==================== 云端收藏夹 / 补题本（PostgreSQL + FSRS-4.5） ====================
def _serialize_bookmark_row(row, now_ts: Optional[float] = None) -> Dict[str, Any]:
    tags = parse_json_list(row[5])
    stuck_tags = parse_json_list(row[10])
    review_hist = parse_json_list(row[19])
    fsrs_view = compute_card_fsrs_view(
        {
            "mastery_grade": row[9],
            "stuck_tags": stuck_tags,
            "fsrs_stability": row[11],
            "fsrs_difficulty": row[12],
            "fsrs_reps": row[13],
            "fsrs_lapses": row[14],
            "fsrs_state": row[15],
            "last_review_sec": row[16],
            "due_sec": row[17],
            "last_variant_id": row[18],
            "review_history": review_hist,
        },
        now_ts=now_ts,
    )
    return {
        "id": row[0],
        "title": row[1],
        "url": row[2],
        "rating": row[3],
        "solved": row[4],
        "tag": tags,
        "note": row[6],
        "created_at": row[7] * 1000,
        "updated_at": row[8] * 1000,
        "fsrs": fsrs_view,
    }


BOOKMARK_SELECT_SQL = """
    SELECT problem_id, title, url, rating, solved, tags_json, note,
           EXTRACT(EPOCH FROM created_at)::BIGINT,
           EXTRACT(EPOCH FROM updated_at)::BIGINT,
           mastery_grade, stuck_tags_json,
           fsrs_stability, fsrs_difficulty, fsrs_reps, fsrs_lapses, fsrs_state,
           EXTRACT(EPOCH FROM last_review_at)::BIGINT,
           EXTRACT(EPOCH FROM due_at)::BIGINT,
           last_variant_id, review_history_json
    FROM bookmarks
"""


@app.get("/api/v1/bookmarks")
def list_bookmarks(account: Dict[str, Any] = Depends(require_account)):
    now_ts = time.time()
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                BOOKMARK_SELECT_SQL
                + " WHERE account_id = %s ORDER BY updated_at DESC LIMIT 300",
                (account["id"],),
            )
            items = [_serialize_bookmark_row(r, now_ts) for r in cur.fetchall()]
    return {"bookmarks": items, "stuck_tag_catalog": STUCK_TAG_CATALOG}


@app.post("/api/v1/bookmarks")
def upsert_bookmark(req: BookmarkUpsertReq, account: Dict[str, Any] = Depends(require_account)):
    pid = req.problem_id.strip()
    tags_json = json.dumps(req.tags[:12], ensure_ascii=False)
    mg = req.mastery_grade if req.mastery_grade in MASTERY_GRADES else None
    st_json = json.dumps(req.stuck_tags[:8], ensure_ascii=False) if req.stuck_tags is not None else None
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO bookmarks (
                    account_id, problem_id, title, url, rating, solved, tags_json, note,
                    mastery_grade, stuck_tags_json, updated_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, COALESCE(%s, 'todo'), COALESCE(%s, '[]'), NOW())
                ON CONFLICT (account_id, problem_id)
                DO UPDATE SET
                    title = CASE WHEN EXCLUDED.title <> '' THEN EXCLUDED.title ELSE bookmarks.title END,
                    url = CASE WHEN EXCLUDED.url <> '' THEN EXCLUDED.url ELSE bookmarks.url END,
                    rating = CASE WHEN EXCLUDED.rating > 0 THEN EXCLUDED.rating ELSE bookmarks.rating END,
                    solved = CASE WHEN EXCLUDED.solved > 0 THEN EXCLUDED.solved ELSE bookmarks.solved END,
                    tags_json = CASE WHEN EXCLUDED.tags_json <> '[]' THEN EXCLUDED.tags_json ELSE bookmarks.tags_json END,
                    note = EXCLUDED.note,
                    mastery_grade = COALESCE(%s, bookmarks.mastery_grade),
                    stuck_tags_json = COALESCE(%s, bookmarks.stuck_tags_json),
                    updated_at = NOW()
                """,
                (
                    account["id"], pid, req.title, req.url, req.rating, req.solved, tags_json, req.note,
                    mg, st_json, mg, st_json,
                ),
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
def start_room_timer(code: str, req: RoomStartReq, request: Request):
    enforce_rate_limit(
        redis_client,
        "room_start",
        f"{get_client_ip(request)}:{code.strip().upper()}",
        limit=8,
        window_sec=300,
        detail="操作过于频繁，请稍后再试",
    )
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
        acquire_cf_api_slot(redis_client)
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
                SELECT id, code, creator_handle, creator_avatar, creator_cf_rating,
                       problem_count, duration_min, rating_min, rating_max, tag_filter,
                       EXTRACT(EPOCH FROM created_at)::BIGINT
                FROM duels
                WHERE opponent_handle_lower = %s AND status = 'pending'
                ORDER BY created_at DESC
                LIMIT 20
                """,
                (hl,),
            )
            pending_duels = [
                {
                    "id": r[0],
                    "code": r[1],
                    "creator_handle": r[2],
                    "creator_avatar": r[3] or "",
                    "creator_cf_rating": int(r[4] or 0),
                    "problem_count": int(r[5] or 4),
                    "duration_min": int(r[6] or 45),
                    "rating_min": int(r[7] or 1400),
                    "rating_max": int(r[8] or 2000),
                    "tag_filter": r[9] or "",
                    "created_at": int(r[10] or 0) * 1000,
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
        "pending_duels": pending_duels,
        "notifications": notices,
        "unread_count": len(invites) + len(pending_duels) + unread_notices,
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


# ==================== 1v1 好友竞速对战 & Duel ELO 体系 ====================
DUEL_PROBLEMSET_CACHE_KEY = "cf:problemset:slim:v1"
DUEL_PROBLEMSET_TTL_SEC = 6 * 3600
DUEL_DEFAULT_ELO = 1400


class DuelCreateReq(BaseModel):
    opponent_handle: str = Field(default="", max_length=64)
    problem_count: int = Field(default=4, ge=2, le=6)
    duration_min: int = Field(default=45, ge=15, le=180)
    rating_mode: str = Field(default="auto", max_length=16)
    rating_min: int = Field(default=1400, ge=800, le=3500)
    rating_max: int = Field(default=2000, ge=800, le=3500)
    tag_filter: str = Field(default="", max_length=48)
    min_contest_id: int = Field(default=1200, ge=0, le=3000)


class DuelRefreshReq(BaseModel):
    side: str = Field(default="both", max_length=16)
    from_client_probe: bool = Field(default=False)


class DuelNotifySubmitReq(BaseModel):
    duel_code: str = Field(default="", max_length=16)
    problem_id: str = Field(default="", max_length=24)
    submission_id: int = Field(default=0, ge=0)
    verdict: str = Field(default="", max_length=48)


def _duel_tier(elo: int) -> Dict[str, str]:
    """段位颜色严格对齐 Codeforces 灰/绿/青/蓝/紫/黄/橙/红/黑红 9 档体系。"""
    e = int(elo or DUEL_DEFAULT_ELO)
    if e >= 3000:
        return {"key": "lgm", "name": "黑红 LGM", "short": "LGM", "color": "#fb7185"}
    if e >= 2400:
        return {"key": "gm", "name": "红名 GM", "short": "GM", "color": "#f87171"}
    if e >= 2300:
        return {"key": "im", "name": "橙名 IM", "short": "IM", "color": "#fb923c"}
    if e >= 2100:
        return {"key": "master", "name": "黄名 Master", "short": "MS", "color": "#fbbf24"}
    if e >= 1900:
        return {"key": "cm", "name": "紫名 CM", "short": "CM", "color": "#c084fc"}
    if e >= 1600:
        return {"key": "expert", "name": "蓝名 Expert", "short": "EX", "color": "#60a5fa"}
    if e >= 1400:
        return {"key": "specialist", "name": "青名 Specialist", "short": "SP", "color": "#2dd4bf"}
    if e >= 1200:
        return {"key": "pupil", "name": "绿名 Pupil", "short": "PP", "color": "#4ade80"}
    return {"key": "newbie", "name": "灰名 Newbie", "short": "NB", "color": "#9ca3af"}


def _gen_duel_code(cur) -> str:
    for _ in range(16):
        code = "".join(secrets.choice(ROOM_CODE_ALPHABET) for _ in range(6))
        cur.execute("SELECT 1 FROM duels WHERE code = %s", (code,))
        if not cur.fetchone():
            return code
    return "".join(secrets.choice(ROOM_CODE_ALPHABET) for _ in range(8))


def _push_user_notice(cur, target_handle_lower: str, kind: str, title: str, body: str, meta: Dict[str, Any]) -> None:
    if not target_handle_lower:
        return
    nid = f"ntf_{secrets.token_hex(6)}"
    cur.execute(
        """
        INSERT INTO user_notifications (id, target_handle_lower, kind, title, body, meta_json, is_read)
        VALUES (%s, %s, %s, %s, %s, %s, FALSE)
        """,
        (nid, target_handle_lower, kind, title[:160], body[:400], json.dumps(meta, ensure_ascii=False)),
    )


def _norm_base_title(title: str) -> str:
    s = re.sub(r"\s+", " ", str(title or "").strip().lower())
    if s.endswith(")"):
        idx = s.rfind("(")
        if idx > 0:
            inside = s[idx + 1 : -1]
            if (
                "version" in inside
                or inside in ("easy", "medium", "hard", "extreme", "simplified")
                or "div." in inside
                or "part " in inside
            ):
                s = re.sub(r"[\s:-]+$", "", s[:idx])
    return s


def _get_cached_cf_problemset() -> List[Dict[str, Any]]:
    try:
        cached = redis_client.get(DUEL_PROBLEMSET_CACHE_KEY)
        if cached:
            parsed = json.loads(cached)
            if isinstance(parsed, list) and len(parsed) > 500:
                return parsed
    except Exception:
        pass

    data = _fetch_cf_json_gzip("problemset.problems", {}, timeout=22)
    slim: List[Dict[str, Any]] = []
    if data and isinstance(data.get("result"), dict):
        probs = data["result"].get("problems") or []
        stats = data["result"].get("problemStatistics") or []
        solved_map: Dict[str, int] = {}
        for st in stats:
            if isinstance(st, dict) and st.get("contestId") and st.get("index"):
                solved_map[f"{st['contestId']}{st['index']}"] = int(st.get("solvedCount") or 0)
        for p in probs:
            if not isinstance(p, dict):
                continue
            cid = p.get("contestId")
            idx = str(p.get("index") or "").strip()
            rating = int(p.get("rating") or 0)
            tags = [str(t) for t in (p.get("tags") or []) if isinstance(t, str)]
            if not isinstance(cid, int) or cid <= 0 or cid >= 100000 or not idx:
                continue
            if rating < 800 or rating > 3500:
                continue
            if "*special" in tags:
                continue
            pid = f"{cid}{idx}"
            slim.append(
                {
                    "id": pid,
                    "c": cid,
                    "i": idx,
                    "n": str(p.get("name") or pid),
                    "r": rating,
                    "t": tags[:10],
                    "s": solved_map.get(pid, 0),
                }
            )
    if slim:
        try:
            redis_client.setex(DUEL_PROBLEMSET_CACHE_KEY, DUEL_PROBLEMSET_TTL_SEC, json.dumps(slim, ensure_ascii=False))
        except Exception:
            pass
        return slim

    # 本地兜底缓存（若 CF problemset 接口短暂波动）
    for path in (
        "/opt/cf-recommender/current/cf_problems_cache.json",
        "/opt/cf-recommender/cf_problems_cache.json",
    ):
        if os.path.exists(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                items = raw if isinstance(raw, list) else (raw.get("problems") or [])
                for p in items:
                    cid = p.get("contestId") or p.get("contest_id")
                    idx = str(p.get("index") or "").strip()
                    rating = int(p.get("rating") or 0)
                    if isinstance(cid, int) and 0 < cid < 100000 and idx and 800 <= rating <= 3500:
                        slim.append(
                            {
                                "id": f"{cid}{idx}",
                                "c": cid,
                                "i": idx,
                                "n": str(p.get("name") or f"{cid}{idx}"),
                                "r": rating,
                                "t": list(p.get("tags") or [])[:10],
                                "s": int(p.get("solvedCount") or p.get("solved") or 0),
                            }
                        )
                if slim:
                    return slim
            except Exception:
                pass
    return []


def _fetch_player_excluded_sets(handle: str) -> Tuple[set, set]:
    ids = set()
    titles = set()
    if not handle:
        return ids, titles
    st = _fetch_cf_json_gzip("user.status", {"handle": handle, "from": 1, "count": 5000}, timeout=16)
    subs = st.get("result") if (st and isinstance(st.get("result"), list)) else []
    for sub in subs:
        if not isinstance(sub, dict):
            continue
        prob = sub.get("problem") or {}
        cid = prob.get("contestId")
        idx = str(prob.get("index") or "").strip()
        if isinstance(cid, int) and cid > 0 and idx:
            ids.add(f"{cid}{idx}")
        if prob.get("name"):
            titles.add(_norm_base_title(str(prob["name"])))
    return ids, titles


def _compute_auto_rating_range(r_a: int, r_b: int, count: int) -> Tuple[int, int]:
    vals = [r for r in (int(r_a or 0), int(r_b or 0)) if r > 0]
    avg = (sum(vals) / len(vals)) if vals else 1400.0
    center = max(900, min(3000, int(round(avg / 100.0) * 100)))
    half = 200 if count <= 3 else (300 if count <= 5 else 400)
    rmin = max(800, center - half)
    rmax = min(3400, center + half)
    return rmin, rmax


def _pick_duel_problems(
    handle_a: str,
    handle_b: str,
    problem_count: int,
    rating_min: int,
    rating_max: int,
    tag_filter: str = "",
    min_contest_id: int = 1200,
) -> List[Dict[str, Any]]:
    problemset = _get_cached_cf_problemset()
    if not problemset:
        raise HTTPException(status_code=503, detail="暂时无法加载 Codeforces 题库，请稍后重试")

    with ThreadPoolExecutor(max_workers=2) as pool:
        fa = pool.submit(_fetch_player_excluded_sets, handle_a)
        fb = pool.submit(_fetch_player_excluded_sets, handle_b)
        ids_a, titles_a = fa.result()
        ids_b, titles_b = fb.result()

    excluded_ids = ids_a | ids_b
    excluded_titles = titles_a | titles_b
    tag_clean = tag_filter.strip().lower()
    rmin = max(800, min(3500, int(rating_min)))
    rmax = max(rmin, min(3500, int(rating_max)))
    n = max(2, min(6, int(problem_count)))

    # 梯度目标难度序列（取整百）
    targets: List[int] = []
    for k in range(n):
        frac = (k / (n - 1)) if n > 1 else 0.5
        t_val = int(round((rmin + (rmax - rmin) * frac) / 100.0) * 100)
        targets.append(max(800, min(3500, t_val)))

    chosen: List[Dict[str, Any]] = []
    used_ids = set(excluded_ids)
    used_titles = set(excluded_titles)
    used_contests = set()

    for target_r in targets:
        picked = None
        for tol, min_cid in ((0, min_contest_id), (100, min_contest_id), (200, min_contest_id), (300, 0), (500, 0)):
            cands = []
            for p in problemset:
                if p["id"] in used_ids or p["c"] in used_contests:
                    continue
                if p["c"] < min_cid:
                    continue
                if abs(p["r"] - target_r) > tol:
                    continue
                if tag_clean and tag_clean not in [t.lower() for t in p["t"]]:
                    continue
                if tag_clean != "interactive" and "interactive" in [t.lower() for t in p["t"]]:
                    continue
                nt = _norm_base_title(p["n"])
                if nt in used_titles:
                    continue
                cands.append(p)
            if cands:
                # 偏爱做过人数较健康、题面质量好的题
                cands.sort(key=lambda x: x["s"], reverse=True)
                pool_top = cands[: min(len(cands), 45)]
                picked = random.choice(pool_top)
                break
        if picked:
            used_ids.add(picked["id"])
            used_titles.add(_norm_base_title(picked["n"]))
            used_contests.add(picked["c"])
            chosen.append(picked)

    if len(chosen) < 2:
        raise HTTPException(
            status_code=400,
            detail="当前难度/专题条件下找不到足够多双方都未做过的题，请放宽难度区间或取消专题筛选",
        )

    chosen.sort(key=lambda x: (x["r"], x["c"]))
    letters = "ABCDEFGH"
    out: List[Dict[str, Any]] = []
    for idx, p in enumerate(chosen):
        out.append(
            {
                "letter": letters[idx],
                "id": p["id"],
                "contest_id": p["c"],
                "index": p["i"],
                "title": p["n"],
                "rating": p["r"],
                "tags": p["t"],
                "solved": p["s"],
                "url": f"https://codeforces.com/problemset/problem/{p['c']}/{p['i']}",
            }
        )
    return out


def _ensure_duel_rating_row(cur, handle: str, avatar: str = "", cf_rating: int = 0) -> Dict[str, Any]:
    hl = handle.lower()
    cur.execute(
        """
        INSERT INTO duel_ratings (handle_lower, handle, avatar, cf_rating)
        VALUES (%s, %s, %s, %s)
        ON CONFLICT (handle_lower) DO UPDATE SET
            handle = EXCLUDED.handle,
            avatar = CASE WHEN EXCLUDED.avatar <> '' THEN EXCLUDED.avatar ELSE duel_ratings.avatar END,
            cf_rating = CASE WHEN EXCLUDED.cf_rating > 0 THEN EXCLUDED.cf_rating ELSE duel_ratings.cf_rating END
        RETURNING handle, avatar, cf_rating, elo, peak_elo, wins, losses, draws, streak, best_streak, total_solved
        """,
        (hl, handle, avatar or "", int(cf_rating or 0)),
    )
    r = cur.fetchone()
    elo = int(r[3])
    return {
        "handle": r[0],
        "avatar": r[1] or "",
        "cf_rating": int(r[2] or 0),
        "elo": elo,
        "peak_elo": int(r[4] or elo),
        "wins": int(r[5] or 0),
        "losses": int(r[6] or 0),
        "draws": int(r[7] or 0),
        "streak": int(r[8] or 0),
        "best_streak": int(r[9] or 0),
        "total_solved": int(r[10] or 0),
        "tier": _duel_tier(elo),
    }


def _settle_duel_elo_locked(
    cur,
    duel_id: str,
    creator_handle: str,
    creator_avatar: str,
    creator_cf_rating: int,
    opponent_handle: str,
    opponent_avatar: str,
    opponent_cf_rating: int,
    winner_side: str,
    finish_reason: str,
    c_solved: int,
    o_solved: int,
    problem_count: int = 4,
    rating_max: int = 2000,
    problems: Optional[List[Dict[str, Any]]] = None,
    standings: Optional[Dict[str, Any]] = None,
) -> Dict[str, int]:
    """原子结算 CF 风格双因子 Duel Rating（对手分差 Seed + Div.2 净胜表现分 + 题单防刷分权重 + 前 5 场定级加速）。"""
    c_row = _ensure_duel_rating_row(cur, creator_handle, creator_avatar, creator_cf_rating)
    o_row = _ensure_duel_rating_row(cur, opponent_handle, opponent_avatar, opponent_cf_rating)

    c_before = c_row["elo"]
    o_before = o_row["elo"]

    # 双方均 0 题且超时/流局，不扣不加 Rating（防止挂机空房刷分）
    if c_solved == 0 and o_solved == 0 and finish_reason in ("time_up", "no_contest"):
        cur.execute(
            """
            UPDATE duels
            SET status = 'finished',
                winner_side = 'draw',
                finish_reason = 'no_contest',
                creator_elo_before = %s,
                creator_elo_after = %s,
                opponent_elo_before = %s,
                opponent_elo_after = %s,
                creator_perf = 0,
                opponent_perf = 0,
                elo_settled = TRUE,
                ended_at = COALESCE(ended_at, NOW())
            WHERE id = %s AND elo_settled = FALSE
            """,
            (c_before, c_before, o_before, o_before, duel_id),
        )
        return {
            "creator_elo_before": c_before,
            "creator_elo_after": c_before,
            "opponent_elo_before": o_before,
            "opponent_elo_after": o_before,
            "creator_perf": 0,
            "opponent_perf": 0,
        }

    # 1. CF 风格定级加速步长：前 5 场 K=80（快速定级），6-15 场 K=48，稳定期 K=32
    c_games = c_row["wins"] + c_row["losses"] + c_row["draws"]
    o_games = o_row["wins"] + o_row["losses"] + o_row["draws"]
    k_c = 80 if c_games < 5 else (48 if c_games < 15 else 32)
    k_o = 80 if o_games < 5 else (48 if o_games < 15 else 32)

    # 2. 因子一：双方当前 Duel Rating 差（CF Logistic 预期胜率）
    exp_c = 1.0 / (1.0 + (10.0 ** ((o_before - c_before) / 400.0)))
    exp_o = 1.0 - exp_c
    score_c = 1.0 if winner_side == "creator" else (0.5 if winner_side == "draw" else 0.0)
    score_o = 1.0 - score_c

    # 3. 因子二：Div.2 风格赛场表现倍率（净胜题数 + AK 碾压）
    gap = abs(int(c_solved) - int(o_solved))
    winner_solved = c_solved if winner_side == "creator" else o_solved
    if winner_side == "draw" or finish_reason in ("resign_creator", "resign_opponent"):
        margin_mult = 1.0
    elif gap == 0:
        margin_mult = 0.90  # 同题数靠罚时险胜
    elif gap == 1:
        margin_mult = 1.05
    elif gap == 2:
        margin_mult = 1.20
    else:
        margin_mult = 1.32
    if winner_side in ("creator", "opponent") and winner_solved >= max(2, int(problem_count or 4)) and gap >= 2:
        margin_mult = max(margin_mult, 1.32)

    # 4. 题单难度防刷分权重（高分号故意开超低难度水题局时衰减加分）
    diff_weight = 1.0
    if winner_side in ("creator", "opponent"):
        winner_before = c_before if winner_side == "creator" else o_before
        top_r = max(800, int(rating_max or 1600))
        deficit = winner_before - top_r
        if deficit > 200:
            diff_weight = max(0.45, 1.0 - (deficit - 200) / 1200.0)

    delta_c = int(round(k_c * (score_c - exp_c) * margin_mult * diff_weight))
    delta_o = int(round(k_o * (score_o - exp_o) * margin_mult * diff_weight))
    if winner_side == "creator":
        delta_c = max(1, delta_c)
        delta_o = min(-1, delta_o)
    elif winner_side == "opponent":
        delta_o = max(1, delta_o)
        delta_c = min(-1, delta_c)

    c_after = max(800, c_before + delta_c)
    o_after = max(800, o_before + delta_o)

    # 5. 计算本场 CF 风格表现分 Performance（综合对手 Rating + 净胜幅度 + 本场 AC 题均分）
    prob_rating_map = {str(p.get("id")): int(p.get("rating") or 0) for p in (problems or []) if isinstance(p, dict)}

    def _avg_solved_rating(side_key: str) -> int:
        if not standings or not isinstance(standings.get(side_key), dict):
            return 0
        vals = [
            prob_rating_map[pid]
            for pid, rec in standings[side_key].items()
            if isinstance(rec, dict) and rec.get("solved") and prob_rating_map.get(pid, 0) > 0
        ]
        return int(round(sum(vals) / len(vals))) if vals else 0

    def _calc_perf(opp_elo: int, is_win: bool, is_draw: bool, avg_prob_r: int) -> int:
        if is_draw:
            base_p = float(opp_elo)
        else:
            if finish_reason in ("resign_creator", "resign_opponent"):
                shift = 260.0
            elif gap == 0:
                shift = 180.0
            else:
                shift = 220.0 + 95.0 * min(3, gap)
            base_p = float(opp_elo) + (shift if is_win else -shift)
        if avg_prob_r > 0:
            blended = 0.72 * base_p + 0.28 * (avg_prob_r + (120.0 if is_win else 0.0))
        else:
            blended = base_p
        return max(800, min(3600, int(round(blended))))

    c_perf = _calc_perf(o_before, winner_side == "creator", winner_side == "draw", _avg_solved_rating("creator"))
    o_perf = _calc_perf(c_before, winner_side == "opponent", winner_side == "draw", _avg_solved_rating("opponent"))

    # 先用 CAS 锁定 duels.elo_settled，防止并发重复结算
    cur.execute(
        """
        UPDATE duels
        SET status = 'finished',
            winner_side = %s,
            finish_reason = %s,
            creator_elo_before = %s,
            creator_elo_after = %s,
            opponent_elo_before = %s,
            opponent_elo_after = %s,
            creator_perf = %s,
            opponent_perf = %s,
            elo_settled = TRUE,
            ended_at = COALESCE(ended_at, NOW())
        WHERE id = %s AND elo_settled = FALSE
        """,
        (winner_side, finish_reason, c_before, c_after, o_before, o_after, c_perf, o_perf, duel_id),
    )
    if (cur.rowcount or 0) == 0:
        return {
            "creator_elo_before": c_before,
            "creator_elo_after": c_before,
            "opponent_elo_before": o_before,
            "opponent_elo_after": o_before,
            "creator_perf": c_perf,
            "opponent_perf": o_perf,
        }

    def _update_player(hl: str, row: Dict[str, Any], new_elo: int, outcome: str, solved_add: int):
        w = row["wins"] + (1 if outcome == "win" else 0)
        l = row["losses"] + (1 if outcome == "loss" else 0)
        d = row["draws"] + (1 if outcome == "draw" else 0)
        if outcome == "win":
            st = (row["streak"] + 1) if row["streak"] > 0 else 1
        elif outcome == "loss":
            st = (row["streak"] - 1) if row["streak"] < 0 else -1
        else:
            st = 0
        best_st = max(row["best_streak"], st)
        peak = max(row["peak_elo"], new_elo)
        cur.execute(
            """
            UPDATE duel_ratings
            SET elo = %s, peak_elo = %s, wins = %s, losses = %s, draws = %s,
                streak = %s, best_streak = %s, total_solved = total_solved + %s, updated_at = NOW()
            WHERE handle_lower = %s
            """,
            (new_elo, peak, w, l, d, st, best_st, int(solved_add), hl),
        )

    c_out = "win" if winner_side == "creator" else ("loss" if winner_side == "opponent" else "draw")
    o_out = "win" if winner_side == "opponent" else ("loss" if winner_side == "creator" else "draw")
    _update_player(creator_handle.lower(), c_row, c_after, c_out, c_solved)
    _update_player(opponent_handle.lower(), o_row, o_after, o_out, o_solved)

    return {
        "creator_elo_before": c_before,
        "creator_elo_after": c_after,
        "opponent_elo_before": o_before,
        "opponent_elo_after": o_after,
        "creator_perf": c_perf,
        "opponent_perf": o_perf,
    }


def _serialize_duel_row(row, h2h: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    try:
        problems = json.loads(row[19] or "[]")
    except Exception:
        problems = []
    try:
        standings = json.loads(row[20] or "{}")
    except Exception:
        standings = {}
    started_ms = int(row[33]) * 1000 if row[33] is not None else 0
    ended_ms = int(row[34]) * 1000 if row[34] is not None else 0
    dur_min = int(row[14] or 45)
    deadline_ms = (started_ms + dur_min * 60 * 1000) if started_ms else 0

    return {
        "id": row[0],
        "code": row[1],
        "status": row[2],
        "creator": {
            "account_id": row[3],
            "handle": row[4],
            "avatar": row[6] or "",
            "cf_rating": int(row[7] or 0),
            "solved": int(row[23] or 0),
            "penalty": int(row[24] or 0),
            "elo_before": int(row[27] or DUEL_DEFAULT_ELO),
            "elo_after": int(row[28] or DUEL_DEFAULT_ELO),
            "elo_delta": int(row[28] or DUEL_DEFAULT_ELO) - int(row[27] or DUEL_DEFAULT_ELO),
            "perf": int(row[36] or 0) if len(row) > 36 else 0,
            "tier": _duel_tier(int(row[28] or DUEL_DEFAULT_ELO)),
        },
        "opponent": {
            "account_id": row[8] or "",
            "handle": row[9] or "",
            "avatar": row[11] or "",
            "cf_rating": int(row[12] or 0),
            "solved": int(row[25] or 0),
            "penalty": int(row[26] or 0),
            "elo_before": int(row[29] or DUEL_DEFAULT_ELO),
            "elo_after": int(row[30] or DUEL_DEFAULT_ELO),
            "elo_delta": int(row[30] or DUEL_DEFAULT_ELO) - int(row[29] or DUEL_DEFAULT_ELO),
            "perf": int(row[37] or 0) if len(row) > 37 else 0,
            "tier": _duel_tier(int(row[30] or DUEL_DEFAULT_ELO)),
        },
        "is_open_invite": bool(row[13]),
        "problem_count": int(row[13 + 1] if False else row[14 - 1]),
        "duration_min": dur_min,
        "rating_min": int(row[16] or 1400),
        "rating_max": int(row[17] or 2000),
        "tag_filter": row[18] or "",
        "problems": problems,
        "standings": standings,
        "winner_side": row[21] or "",
        "finish_reason": row[22] or "",
        "elo_settled": bool(row[31]),
        "created_at": int(row[32] or 0) * 1000,
        "started_at": started_ms,
        "deadline_at": deadline_ms,
        "ended_at": ended_ms,
        "last_polled_at": int(row[35]) * 1000 if row[35] is not None else 0,
        "h2h": h2h,
    }


DUEL_SELECT_SQL = """
    SELECT id, code, status,
           creator_account_id, creator_handle, creator_handle_lower, creator_avatar, creator_cf_rating,
           opponent_account_id, opponent_handle, opponent_handle_lower, opponent_avatar, opponent_cf_rating,
           is_open_invite, duration_min, problem_count, rating_min, rating_max, tag_filter,
           problems_json, standings_json, winner_side, finish_reason,
           creator_solved, creator_penalty, opponent_solved, opponent_penalty,
           creator_elo_before, creator_elo_after, opponent_elo_before, opponent_elo_after,
           elo_settled,
           EXTRACT(EPOCH FROM created_at)::BIGINT,
           EXTRACT(EPOCH FROM started_at)::BIGINT,
           EXTRACT(EPOCH FROM ended_at)::BIGINT,
           EXTRACT(EPOCH FROM last_polled_at)::BIGINT,
           creator_perf, opponent_perf
    FROM duels
"""


def _fix_serialize_duel(row, h2h: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    out = _serialize_duel_row(row, h2h)
    # 显式修正 row[15]=problem_count, row[14]=duration_min
    out["problem_count"] = int(row[15] or 4)
    out["duration_min"] = int(row[14] or 45)
    return out


def _compute_h2h(cur, handle_a: str, handle_b: str) -> Dict[str, Any]:
    al = handle_a.strip().lower()
    bl = handle_b.strip().lower()
    if not al or not bl or al == bl:
        return {"a_wins": 0, "b_wins": 0, "draws": 0, "total": 0, "recent": []}
    cur.execute(
        """
        SELECT code, creator_handle, opponent_handle, winner_side, finish_reason,
               creator_solved, creator_penalty, opponent_solved, opponent_penalty,
               EXTRACT(EPOCH FROM ended_at)::BIGINT
        FROM duels
        WHERE status = 'finished'
          AND finish_reason <> 'no_contest'
          AND (
              (creator_handle_lower = %s AND opponent_handle_lower = %s)
              OR (creator_handle_lower = %s AND opponent_handle_lower = %s)
          )
        ORDER BY ended_at DESC NULLS LAST
        LIMIT 20
        """,
        (al, bl, bl, al),
    )
    a_wins = 0
    b_wins = 0
    draws = 0
    recent = []
    for r in cur.fetchall():
        c_is_a = (r[1] or "").lower() == al
        ws = r[3] or "draw"
        if ws == "draw":
            draws += 1
            winner_handle = ""
        elif (ws == "creator" and c_is_a) or (ws == "opponent" and not c_is_a):
            a_wins += 1
            winner_handle = handle_a
        else:
            b_wins += 1
            winner_handle = handle_b
        recent.append(
            {
                "code": r[0],
                "creator_handle": r[1],
                "opponent_handle": r[2],
                "winner_handle": winner_handle,
                "winner_side": ws,
                "creator_solved": int(r[5] or 0),
                "creator_penalty": int(r[6] or 0),
                "opponent_solved": int(r[7] or 0),
                "opponent_penalty": int(r[8] or 0),
                "ended_at": int(r[9] or 0) * 1000,
            }
        )
    return {
        "handle_a": handle_a,
        "handle_b": handle_b,
        "a_wins": a_wins,
        "b_wins": b_wins,
        "draws": draws,
        "total": a_wins + b_wins + draws,
        "recent": recent[:8],
    }


def _poll_and_update_duel(
    code: str,
    force: bool = False,
    target_side: str = "both",
    fast_signal: bool = False,
) -> Dict[str, Any]:
    clean = code.strip().upper()
    side_mode = target_side if target_side in ("creator", "opponent") else "both"
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(DUEL_SELECT_SQL + " WHERE UPPER(code) = %s", (clean,))
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="对战房间不存在")

            duel_id = row[0]
            status = row[2]
            c_handle = row[4]
            o_handle = row[9]
            started_sec = int(row[33] or 0)
            dur_min = int(row[14] or 45)
            last_polled_sec = int(row[35] or 0)
            now_sec = int(time.time())
            deadline_sec = started_sec + dur_min * 60 if started_sec else 0

            if status != "running" or not started_sec or not o_handle:
                h2h = _compute_h2h(cur, c_handle, o_handle) if o_handle else None
                return _fix_serialize_duel(row, h2h)

            # 后端兜底轮询降至 35 秒（大幅节省服务器 IP 的 CF API 配额），仅插件信号/前端探活变更时立即核验
            min_gap = 2 if fast_signal else (3 if force else 35)
            if now_sec < deadline_sec and (now_sec - last_polled_sec) < min_gap:
                h2h = _compute_h2h(cur, c_handle, o_handle)
                return _fix_serialize_duel(row, h2h)

            try:
                problems = json.loads(row[19] or "[]")
            except Exception:
                problems = []
            try:
                prev_standings = json.loads(row[20] or "{}")
            except Exception:
                prev_standings = {}

    prob_by_id = {str(p["id"]): p for p in problems if isinstance(p, dict) and p.get("id")}
    if now_sec >= deadline_sec:
        side_mode = "both"

    fetch_count = 20 if (fast_signal and side_mode != "both") else 45
    res_c = None
    res_o = None
    if side_mode == "both":
        with ThreadPoolExecutor(max_workers=2) as pool:
            fc = pool.submit(_fetch_cf_json_gzip, "user.status", {"handle": c_handle, "from": 1, "count": fetch_count}, 12)
            fo = pool.submit(_fetch_cf_json_gzip, "user.status", {"handle": o_handle, "from": 1, "count": fetch_count}, 12)
            res_c = fc.result()
            res_o = fo.result()
    elif side_mode == "creator":
        res_c = _fetch_cf_json_gzip("user.status", {"handle": c_handle, "from": 1, "count": fetch_count}, 12)
    else:
        res_o = _fetch_cf_json_gzip("user.status", {"handle": o_handle, "from": 1, "count": fetch_count}, 12)

    def _eval_side(subs_resp, side_name: str, handle: str):
        subs = subs_resp.get("result") if (subs_resp and isinstance(subs_resp.get("result"), list)) else []
        valid_subs = []
        for s in subs:
            if not isinstance(s, dict):
                continue
            ts = int(s.get("creationTimeSeconds") or 0)
            if ts < started_sec - 5 or ts > deadline_sec + 10:
                continue
            prob = s.get("problem") or {}
            pid = f"{prob.get('contestId')}{prob.get('index')}"
            if pid not in prob_by_id:
                continue
            valid_subs.append((int(s.get("id") or 0), ts, pid, str(s.get("verdict") or "")))
        valid_subs.sort(key=lambda x: x[0])

        per_prob: Dict[str, Dict[str, Any]] = {}
        for pid in prob_by_id:
            per_prob[pid] = {
                "solved": False,
                "ac_sec": None,
                "wrong": 0,
                "penalty": 0,
                "testing": False,
                "last_verdict": "",
            }

        events: List[Dict[str, Any]] = []
        for sub_id, ts, pid, verdict in valid_subs:
            st_p = per_prob[pid]
            if st_p["solved"]:
                continue
            elapsed = max(0, ts - started_sec)
            letter = prob_by_id[pid].get("letter", "")
            if verdict in ("", "TESTING"):
                st_p["testing"] = True
                st_p["last_verdict"] = "TESTING"
                continue
            if verdict == "COMPILATION_ERROR":
                st_p["last_verdict"] = "CE"
                continue
            if verdict == "OK":
                st_p["solved"] = True
                st_p["testing"] = False
                st_p["ac_sec"] = elapsed
                st_p["penalty"] = (elapsed // 60) + 20 * st_p["wrong"]
                st_p["last_verdict"] = "OK"
                events.append(
                    {
                        "sub_id": sub_id,
                        "ts_sec": elapsed,
                        "side": side_name,
                        "handle": handle,
                        "letter": letter,
                        "problem_id": pid,
                        "verdict": "OK",
                        "wrong": st_p["wrong"],
                        "penalty_add": st_p["penalty"],
                    }
                )
            else:
                st_p["wrong"] += 1
                st_p["testing"] = False
                st_p["last_verdict"] = verdict
                events.append(
                    {
                        "sub_id": sub_id,
                        "ts_sec": elapsed,
                        "side": side_name,
                        "handle": handle,
                        "letter": letter,
                        "problem_id": pid,
                        "verdict": verdict,
                        "wrong": st_p["wrong"],
                        "penalty_add": 0,
                    }
                )

        solved_cnt = sum(1 for v in per_prob.values() if v["solved"])
        total_pen = sum(v["penalty"] for v in per_prob.values() if v["solved"])
        last_ac = max([v["ac_sec"] for v in per_prob.values() if v["solved"] and v["ac_sec"] is not None] or [0])
        return per_prob, solved_cnt, total_pen, last_ac, events

    def _keep_side(side_name: str):
        per_prob = prev_standings.get(side_name) if isinstance(prev_standings.get(side_name), dict) else {}
        for pid in prob_by_id:
            if pid not in per_prob:
                per_prob[pid] = {"solved": False, "ac_sec": None, "wrong": 0, "penalty": 0, "testing": False, "last_verdict": ""}
        solved_cnt = sum(1 for v in per_prob.values() if isinstance(v, dict) and v.get("solved"))
        total_pen = sum(int(v.get("penalty") or 0) for v in per_prob.values() if isinstance(v, dict) and v.get("solved"))
        last_ac = int(prev_standings.get(f"{side_name}_last_ac") or 0)
        prev_ev = [e for e in (prev_standings.get("events") or []) if isinstance(e, dict) and e.get("side") == side_name]
        return per_prob, solved_cnt, total_pen, last_ac, prev_ev

    if side_mode in ("both", "creator") and res_c is not None:
        c_probs, c_solved, c_pen, c_last_ac, c_events = _eval_side(res_c, "creator", c_handle)
    else:
        c_probs, c_solved, c_pen, c_last_ac, c_events = _keep_side("creator")

    if side_mode in ("both", "opponent") and res_o is not None:
        o_probs, o_solved, o_pen, o_last_ac, o_events = _eval_side(res_o, "opponent", o_handle)
    else:
        o_probs, o_solved, o_pen, o_last_ac, o_events = _keep_side("opponent")

    all_events = sorted(c_events + o_events, key=lambda x: (x.get("ts_sec", 0), x.get("sub_id", 0)), reverse=True)[:40]
    standings_obj = {
        "creator": c_probs,
        "opponent": o_probs,
        "creator_last_ac": c_last_ac,
        "opponent_last_ac": o_last_ac,
        "events": all_events,
        "polled_at": int(time.time() * 1000),
    }

    p_count = len(problems) or int(row[15] or 4)
    both_ak = c_solved >= p_count and o_solved >= p_count
    time_up = now_sec >= deadline_sec
    should_finish = both_ak or time_up

    # 使用完整 ACID 事务保证 standings、duels.elo_settled、duel_ratings 与通知原子提交
    with get_db_tx() as (_conn, cur):
        cur.execute(
            """
            UPDATE duels
            SET standings_json = %s,
                creator_solved = %s,
                creator_penalty = %s,
                opponent_solved = %s,
                opponent_penalty = %s,
                last_polled_at = NOW()
            WHERE id = %s AND status = 'running'
            """,
            (json.dumps(standings_obj, ensure_ascii=False), c_solved, c_pen, o_solved, o_pen, duel_id),
        )
        updated_running = (cur.rowcount or 0) > 0

        if should_finish and updated_running:
            if c_solved != o_solved:
                winner = "creator" if c_solved > o_solved else "opponent"
            elif c_pen != o_pen:
                winner = "creator" if c_pen < o_pen else "opponent"
            elif c_last_ac != o_last_ac:
                winner = "creator" if c_last_ac < o_last_ac else "opponent"
            else:
                winner = "draw"
            reason = "completed" if both_ak else "time_up"
            elo_res = _settle_duel_elo_locked(
                cur,
                duel_id,
                c_handle,
                row[6] or "",
                int(row[7] or 0),
                o_handle,
                row[11] or "",
                int(row[12] or 0),
                winner,
                reason,
                c_solved,
                o_solved,
                problem_count=p_count,
                rating_max=int(row[17] or 2000),
                problems=problems,
                standings=standings_obj,
            )
            score_txt = f"{c_handle} {c_solved}题({c_pen}分) vs {o_handle} {o_solved}题({o_pen}分)"
            win_label = "平局" if winner == "draw" else f"{c_handle if winner == 'creator' else o_handle} 获胜"
            for target_hl, d_elo, perf_v in (
                (c_handle.lower(), elo_res["creator_elo_after"] - elo_res["creator_elo_before"], elo_res.get("creator_perf", 0)),
                (o_handle.lower(), elo_res["opponent_elo_after"] - elo_res["opponent_elo_before"], elo_res.get("opponent_perf", 0)),
            ):
                sign = f"+{d_elo}" if d_elo > 0 else str(d_elo)
                perf_txt = f" · Perf {perf_v}" if perf_v > 0 else ""
                _push_user_notice(
                    cur,
                    target_hl,
                    "duel_finished",
                    f"⚔️ 对战结算：{win_label}",
                    f"{score_txt} · Duel Rating {sign}{perf_txt}",
                    {"duel_code": clean},
                )

        cur.execute(DUEL_SELECT_SQL + " WHERE id = %s", (duel_id,))
        updated = cur.fetchone()
        h2h = _compute_h2h(cur, c_handle, o_handle)
        serialized = _fix_serialize_duel(updated, h2h)

    publish_duel_update(redis_client, clean, serialized)
    return serialized



@app.get("/api/v1/duels/overview")
def duels_overview(authorization: Optional[str] = Header(default=None)):
    raw = extract_bearer_token(authorization)
    acc = None
    with get_db() as conn:
        with conn.cursor() as cur:
            if raw:
                acc = find_account_by_raw_token(cur, raw)

            # 全局 Duel ELO 排行榜（前 30 名）
            cur.execute(
                """
                SELECT handle, avatar, cf_rating, elo, peak_elo, wins, losses, draws, streak, best_streak, total_solved
                FROM duel_ratings
                WHERE (wins + losses + draws) > 0
                ORDER BY elo DESC, wins DESC, total_solved DESC
                LIMIT 30
                """
            )
            leaderboard = []
            for idx, r in enumerate(cur.fetchall(), start=1):
                elo = int(r[3] or DUEL_DEFAULT_ELO)
                leaderboard.append(
                    {
                        "rank": idx,
                        "handle": r[0],
                        "avatar": r[1] or "",
                        "cf_rating": int(r[2] or 0),
                        "elo": elo,
                        "peak_elo": int(r[4] or elo),
                        "wins": int(r[5] or 0),
                        "losses": int(r[6] or 0),
                        "draws": int(r[7] or 0),
                        "streak": int(r[8] or 0),
                        "best_streak": int(r[9] or 0),
                        "total_solved": int(r[10] or 0),
                        "tier": _duel_tier(elo),
                    }
                )

            my_rating = None
            active_duels = []
            history_duels = []
            if acc and acc["is_verified"] and acc["verified_handle"]:
                hl = acc["verified_handle"].lower()
                cur.execute(
                    """
                    SELECT handle, avatar, cf_rating, elo, peak_elo, wins, losses, draws, streak, best_streak, total_solved
                    FROM duel_ratings
                    WHERE handle_lower = %s
                    """,
                    (hl,),
                )
                mr = cur.fetchone()
                if mr:
                    elo = int(mr[3] or DUEL_DEFAULT_ELO)
                    my_rating = {
                        "handle": mr[0],
                        "avatar": mr[1] or "",
                        "cf_rating": int(mr[2] or 0),
                        "elo": elo,
                        "peak_elo": int(mr[4] or elo),
                        "wins": int(mr[5] or 0),
                        "losses": int(mr[6] or 0),
                        "draws": int(mr[7] or 0),
                        "streak": int(mr[8] or 0),
                        "best_streak": int(mr[9] or 0),
                        "total_solved": int(mr[10] or 0),
                        "tier": _duel_tier(elo),
                    }
                else:
                    my_rating = {
                        "handle": acc["verified_handle"],
                        "avatar": "",
                        "cf_rating": 0,
                        "elo": DUEL_DEFAULT_ELO,
                        "peak_elo": DUEL_DEFAULT_ELO,
                        "wins": 0,
                        "losses": 0,
                        "draws": 0,
                        "streak": 0,
                        "best_streak": 0,
                        "total_solved": 0,
                        "tier": _duel_tier(DUEL_DEFAULT_ELO),
                    }

                cur.execute(
                    DUEL_SELECT_SQL
                    + """
                    WHERE (creator_handle_lower = %s OR opponent_handle_lower = %s)
                      AND status IN ('pending', 'running')
                    ORDER BY created_at DESC
                    LIMIT 20
                    """,
                    (hl, hl),
                )
                active_duels = [_fix_serialize_duel(r) for r in cur.fetchall()]

                cur.execute(
                    DUEL_SELECT_SQL
                    + """
                    WHERE (creator_handle_lower = %s OR opponent_handle_lower = %s)
                      AND status IN ('finished', 'declined', 'cancelled')
                    ORDER BY COALESCE(ended_at, created_at) DESC
                    LIMIT 25
                    """,
                    (hl, hl),
                )
                history_duels = [_fix_serialize_duel(r) for r in cur.fetchall()]

            # 全站最近完成的 10 场公开对战（观战/热闹氛围）
            cur.execute(
                DUEL_SELECT_SQL
                + """
                WHERE status IN ('running', 'finished')
                ORDER BY COALESCE(started_at, created_at) DESC
                LIMIT 10
                """
            )
            recent_public = [_fix_serialize_duel(r) for r in cur.fetchall()]

    return {
        "my_rating": my_rating,
        "active_duels": active_duels,
        "history_duels": history_duels,
        "leaderboard": leaderboard,
        "recent_public": recent_public,
    }


@app.get("/api/v1/duels/h2h/{handle_a}/{handle_b}")
def duel_h2h(handle_a: str, handle_b: str):
    with get_db() as conn:
        with conn.cursor() as cur:
            h2h = _compute_h2h(cur, handle_a, handle_b)
            cur.execute(
                "SELECT handle_lower, elo, wins, losses, draws FROM duel_ratings WHERE handle_lower IN (%s, %s)",
                (handle_a.lower(), handle_b.lower()),
            )
            elo_map = {r[0]: {"elo": int(r[1]), "wins": int(r[2]), "losses": int(r[3]), "draws": int(r[4]), "tier": _duel_tier(int(r[1]))} for r in cur.fetchall()}
    return {
        "h2h": h2h,
        "elo_a": elo_map.get(handle_a.lower(), {"elo": DUEL_DEFAULT_ELO, "wins": 0, "losses": 0, "draws": 0, "tier": _duel_tier(DUEL_DEFAULT_ELO)}),
        "elo_b": elo_map.get(handle_b.lower(), {"elo": DUEL_DEFAULT_ELO, "wins": 0, "losses": 0, "draws": 0, "tier": _duel_tier(DUEL_DEFAULT_ELO)}),
    }


@app.post("/api/v1/duels")
def create_duel(req: DuelCreateReq, account: Dict[str, Any] = Depends(require_verified_account)):
    c_handle = account["verified_handle"]
    c_hl = c_handle.lower()
    raw_opp = req.opponent_handle.strip()
    is_open = not bool(raw_opp)

    if raw_opp:
        if not HANDLE_RE.match(raw_opp):
            raise HTTPException(status_code=400, detail="对手 CF 用户名格式不正确")
        if raw_opp.lower() == c_hl:
            raise HTTPException(status_code=400, detail="不能向自己发起好友对战")

    # 拉取发起者（及指定对手）CF 信息
    handles_q = f"{c_handle};{raw_opp}" if raw_opp else c_handle
    info_data = fetch_cf_api_json("user.info", {"handles": handles_q}, timeout=10)
    users = info_data.get("result") or []
    info_map = {str(u.get("handle") or "").lower(): u for u in users if isinstance(u, dict)}

    c_info = info_map.get(c_hl) or {}
    c_avatar = str(c_info.get("titlePhoto") or c_info.get("avatar") or "")
    c_cf_rating = int(c_info.get("rating") or 0)

    o_handle = ""
    o_hl = ""
    o_avatar = ""
    o_cf_rating = 0
    if raw_opp:
        o_info = info_map.get(raw_opp.lower())
        if not o_info:
            raise HTTPException(status_code=404, detail=f"未找到 Codeforces 用户：{raw_opp}")
        o_handle = str(o_info.get("handle") or raw_opp)
        o_hl = o_handle.lower()
        o_avatar = str(o_info.get("titlePhoto") or o_info.get("avatar") or "")
        o_cf_rating = int(o_info.get("rating") or 0)

    if req.rating_mode.strip().lower() == "auto":
        rmin, rmax = _compute_auto_rating_range(c_cf_rating, o_cf_rating, req.problem_count)
    else:
        rmin = max(800, min(3500, req.rating_min))
        rmax = max(rmin, min(3500, req.rating_max))

    duel_id = f"duel_{secrets.token_hex(8)}"
    with get_db() as conn:
        with conn.cursor() as cur:
            code = _gen_duel_code(cur)
            c_elo_row = _ensure_duel_rating_row(cur, c_handle, c_avatar, c_cf_rating)
            o_elo_val = DUEL_DEFAULT_ELO
            if o_handle:
                o_elo_row = _ensure_duel_rating_row(cur, o_handle, o_avatar, o_cf_rating)
                o_elo_val = o_elo_row["elo"]

            cur.execute(
                """
                INSERT INTO duels (
                    id, code, status,
                    creator_account_id, creator_handle, creator_handle_lower, creator_avatar, creator_cf_rating,
                    opponent_handle, opponent_handle_lower, opponent_avatar, opponent_cf_rating,
                    is_open_invite, problem_count, duration_min, rating_min, rating_max, tag_filter, min_contest_id,
                    creator_elo_before, creator_elo_after, opponent_elo_before, opponent_elo_after
                )
                VALUES (
                    %s, %s, 'pending',
                    %s, %s, %s, %s, %s,
                    %s, %s, %s, %s,
                    %s, %s, %s, %s, %s, %s, %s,
                    %s, %s, %s, %s
                )
                """,
                (
                    duel_id, code,
                    account["id"], c_handle, c_hl, c_avatar, c_cf_rating,
                    o_handle, o_hl, o_avatar, o_cf_rating,
                    is_open, req.problem_count, req.duration_min, rmin, rmax, req.tag_filter.strip(), req.min_contest_id,
                    c_elo_row["elo"], c_elo_row["elo"], o_elo_val, o_elo_val,
                ),
            )

            if o_hl:
                tag_txt = f" · 专题 {req.tag_filter.strip()}" if req.tag_filter.strip() else ""
                _push_user_notice(
                    cur,
                    o_hl,
                    "duel_invite",
                    f"⚔️ {c_handle} 向你发起 1v1 竞速对战",
                    f"{req.problem_count} 题 · {req.duration_min} 分钟 · 难度 {rmin}-{rmax}{tag_txt}",
                    {"duel_code": code, "creator_handle": c_handle},
                )

            cur.execute(DUEL_SELECT_SQL + " WHERE id = %s", (duel_id,))
            row = cur.fetchone()
            h2h = _compute_h2h(cur, c_handle, o_handle) if o_handle else None
    return _fix_serialize_duel(row, h2h)


@app.get("/api/v1/duels/my-active")
def get_my_active_duels(account: Dict[str, Any] = Depends(require_verified_account)):
    """供油猴插件快速查询当前用户是否有进行中的 1v1 对战（纯查库，零 CF API 消耗）。"""
    hl = account["verified_handle"].lower()
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT code, creator_handle, opponent_handle, problems_json,
                       EXTRACT(EPOCH FROM started_at)::BIGINT, duration_min
                FROM duels
                WHERE status = 'running'
                  AND (creator_handle_lower = %s OR opponent_handle_lower = %s)
                ORDER BY started_at DESC
                LIMIT 5
                """,
                (hl, hl),
            )
            active = []
            for r in cur.fetchall():
                try:
                    probs = json.loads(r[3] or "[]")
                except Exception:
                    probs = []
                started_ms = int(r[4] or 0) * 1000
                dur_min = int(r[5] or 45)
                active.append(
                    {
                        "code": r[0],
                        "creator_handle": r[1],
                        "opponent_handle": r[2],
                        "problem_ids": [str(p.get("id")) for p in probs if isinstance(p, dict) and p.get("id")],
                        "started_at": started_ms,
                        "deadline_at": started_ms + dur_min * 60 * 1000 if started_ms else 0,
                    }
                )
    return {"ok": True, "active": active}


@app.post("/api/v1/duels/notify-submit")
def notify_duel_submit(
    req: Optional[DuelNotifySubmitReq] = Body(default=None),
    account: Dict[str, Any] = Depends(require_verified_account),
):
    """油猴插件在 CF 检测到新提交或判题结果后主动发信号，后端立即定向单边核验（秒级更新 + 防作弊 + 极低频率）。"""
    hl = account["verified_handle"].lower()
    req_code = (req.duel_code.strip().upper() if (req and req.duel_code) else "")
    req_pid = (req.problem_id.strip().upper() if (req and req.problem_id) else "")

    targets: List[Tuple[str, str]] = []
    with get_db() as conn:
        with conn.cursor() as cur:
            if req_code:
                cur.execute(
                    """
                    SELECT code, creator_handle_lower, opponent_handle_lower, problems_json
                    FROM duels
                    WHERE UPPER(code) = %s AND status = 'running'
                    """,
                    (req_code,),
                )
            else:
                cur.execute(
                    """
                    SELECT code, creator_handle_lower, opponent_handle_lower, problems_json
                    FROM duels
                    WHERE status = 'running'
                      AND (creator_handle_lower = %s OR opponent_handle_lower = %s)
                    ORDER BY started_at DESC
                    LIMIT 5
                    """,
                    (hl, hl),
                )
            for r in cur.fetchall():
                dcode, c_hl, o_hl, pjson = r
                if hl not in (c_hl, o_hl):
                    continue
                if req_pid:
                    try:
                        pids = {str(p.get("id", "")).upper() for p in json.loads(pjson or "[]") if isinstance(p, dict)}
                    except Exception:
                        pids = set()
                    if pids and req_pid not in pids:
                        continue
                my_side = "creator" if hl == c_hl else "opponent"
                targets.append((dcode, my_side))

    updated_duels = []
    for dcode, my_side in targets:
        try:
            updated_duels.append(_poll_and_update_duel(dcode, force=True, target_side=my_side, fast_signal=True))
        except Exception:
            pass

    return {"ok": True, "matched": len(updated_duels), "duels": updated_duels}


@app.get("/api/v1/duels/{code}/stream")
async def stream_duel_updates(code: str):
    """SSE 实时对战状态流：基于 Redis Pub/Sub，亚秒级推送应战/提交/结算事件。"""
    initial = await asyncio.to_thread(_poll_and_update_duel, code, False, "both", False)
    return StreamingResponse(
        iter_duel_sse_events(REDIS_URL, code, initial),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/api/v1/duels/{code}")
def get_duel_detail(code: str):
    return _poll_and_update_duel(code, force=False, target_side="both", fast_signal=False)


@app.post("/api/v1/duels/{code}/refresh")
def refresh_duel_detail(code: str, request: Request, req: Optional[DuelRefreshReq] = Body(default=None)):
    enforce_rate_limit(
        redis_client,
        "duel_refresh",
        f"{get_client_ip(request)}:{code.strip().upper()}",
        limit=25,
        window_sec=60,
        detail="对战刷新过于频繁，请稍候几秒再试",
    )
    side = (req.side if req else "both") or "both"
    from_probe = bool(req.from_client_probe) if req else False
    return _poll_and_update_duel(code, force=True, target_side=side, fast_signal=from_probe)


@app.post("/api/v1/duels/{code}/accept")
def accept_duel(code: str, account: Dict[str, Any] = Depends(require_verified_account)):
    clean = code.strip().upper()
    o_handle = account["verified_handle"]
    o_hl = o_handle.lower()

    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(DUEL_SELECT_SQL + " WHERE UPPER(code) = %s", (clean,))
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="对战房间不存在")
            if row[2] != "pending":
                raise HTTPException(status_code=400, detail="该对战已开始或已结束")
            if row[5] == o_hl:
                raise HTTPException(status_code=400, detail="不能自己接受自己发起的对战")
            if not row[13] and row[10] and row[10] != o_hl:
                raise HTTPException(status_code=403, detail=f"该约战仅限 {row[9]} 接受")

            duel_id = row[0]
            c_handle = row[4]
            c_cf_rating = int(row[7] or 0)
            p_count = int(row[15] or 4)
            rmin = int(row[16] or 1400)
            rmax = int(row[17] or 2000)
            tag_filter = row[18] or ""
            is_open = bool(row[13])
            cur.execute("SELECT min_contest_id FROM duels WHERE id = %s", (duel_id,))
            mc_row = cur.fetchone()
            min_cid = int(mc_row[0] or 1200) if mc_row else 1200

    # 拉取应战者 CF 信息（开放链接约战时重算自动难度）
    o_avatar = row[11] or ""
    o_cf_rating = int(row[12] or 0)
    if not o_avatar or o_cf_rating == 0:
        oi = _fetch_cf_json_gzip("user.info", {"handles": o_handle}, timeout=10)
        if oi and isinstance(oi.get("result"), list) and oi["result"]:
            u = oi["result"][0]
            o_avatar = str(u.get("titlePhoto") or u.get("avatar") or "")
            o_cf_rating = int(u.get("rating") or 0)

    if is_open and rmin == _compute_auto_rating_range(c_cf_rating, 0, p_count)[0]:
        rmin, rmax = _compute_auto_rating_range(c_cf_rating, o_cf_rating, p_count)

    # 抽取双方均未做过的梯度好题
    problems = _pick_duel_problems(c_handle, o_handle, p_count, rmin, rmax, tag_filter, min_cid)

    init_standings = {
        "creator": {p["id"]: {"solved": False, "ac_sec": None, "wrong": 0, "penalty": 0, "testing": False, "last_verdict": ""} for p in problems},
        "opponent": {p["id"]: {"solved": False, "ac_sec": None, "wrong": 0, "penalty": 0, "testing": False, "last_verdict": ""} for p in problems},
        "creator_last_ac": 0,
        "opponent_last_ac": 0,
        "events": [],
        "polled_at": int(time.time() * 1000),
    }

    with get_db_tx() as (_conn, cur):
        c_elo_row = _ensure_duel_rating_row(cur, c_handle, row[6] or "", c_cf_rating)
        o_elo_row = _ensure_duel_rating_row(cur, o_handle, o_avatar, o_cf_rating)

        cur.execute(
            """
            UPDATE duels
            SET status = 'running',
                opponent_account_id = %s,
                opponent_handle = %s,
                opponent_handle_lower = %s,
                opponent_avatar = %s,
                opponent_cf_rating = %s,
                rating_min = %s,
                rating_max = %s,
                problem_count = %s,
                problems_json = %s,
                standings_json = %s,
                creator_elo_before = %s,
                creator_elo_after = %s,
                opponent_elo_before = %s,
                opponent_elo_after = %s,
                started_at = NOW(),
                last_polled_at = NOW()
            WHERE id = %s AND status = 'pending'
            """,
            (
                account["id"], o_handle, o_hl, o_avatar, o_cf_rating,
                rmin, rmax, len(problems),
                json.dumps(problems, ensure_ascii=False),
                json.dumps(init_standings, ensure_ascii=False),
                c_elo_row["elo"], c_elo_row["elo"],
                o_elo_row["elo"], o_elo_row["elo"],
                duel_id,
            ),
        )
        if (cur.rowcount or 0) == 0:
            raise HTTPException(status_code=409, detail="该对战已被接受或已取消")

        _push_user_notice(
            cur,
            c_handle.lower(),
            "duel_started",
            f"🔥 {o_handle} 已应战，对战正式开打！",
            f"房间 {clean} 已抽题并开始倒计时，快去抢占先机！",
            {"duel_code": clean},
        )

        cur.execute(DUEL_SELECT_SQL + " WHERE id = %s", (duel_id,))
        updated = cur.fetchone()
        h2h = _compute_h2h(cur, c_handle, o_handle)
        serialized = _fix_serialize_duel(updated, h2h)

    publish_duel_update(redis_client, clean, serialized)
    return serialized



@app.post("/api/v1/duels/{code}/decline")
def decline_duel(code: str, account: Dict[str, Any] = Depends(require_verified_account)):
    clean = code.strip().upper()
    hl = account["verified_handle"].lower()
    with get_db_tx() as (_conn, cur):
        cur.execute(
            "SELECT id, status, creator_handle_lower, opponent_handle_lower FROM duels WHERE UPPER(code) = %s FOR UPDATE",
            (clean,),
        )
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="对战不存在")
        if row[1] != "pending":
            raise HTTPException(status_code=400, detail="该约战已不在等待状态")
        if row[3] != hl:
            raise HTTPException(status_code=403, detail="只有被邀请方可婉拒此约战")
        cur.execute(
            "UPDATE duels SET status = 'declined', finish_reason = 'declined', ended_at = NOW() WHERE id = %s",
            (row[0],),
        )
        _push_user_notice(
            cur,
            row[2],
            "duel_declined",
            f"{account['verified_handle']} 婉拒了你的约战",
            f"房间 {clean} 已关闭，可以稍后再约。",
            {"duel_code": clean},
        )
        cur.execute(DUEL_SELECT_SQL + " WHERE id = %s", (row[0],))
        updated = cur.fetchone()
        h2h = _compute_h2h(cur, updated[4], updated[9])
        serialized = _fix_serialize_duel(updated, h2h)

    publish_duel_update(redis_client, clean, serialized)
    return {"ok": True}


@app.post("/api/v1/duels/{code}/cancel")
def cancel_duel(code: str, account: Dict[str, Any] = Depends(require_verified_account)):
    clean = code.strip().upper()
    hl = account["verified_handle"].lower()
    with get_db_tx() as (_conn, cur):
        cur.execute(
            """
            SELECT id, status, creator_handle_lower, opponent_handle_lower,
                   creator_solved, opponent_solved,
                   EXTRACT(EPOCH FROM started_at)::BIGINT
            FROM duels WHERE UPPER(code) = %s FOR UPDATE
            """,
            (clean,),
        )
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="对战不存在")
        duel_id, status, c_hl, o_hl, cs, os_, started_sec = row
        if status == "pending":
            if c_hl != hl:
                raise HTTPException(status_code=403, detail="只有发起者可以取消等待中的约战")
        elif status == "running":
            if hl not in (c_hl, o_hl):
                raise HTTPException(status_code=403, detail="你不是本场对战参与者")
            elapsed = int(time.time()) - int(started_sec or 0)
            if (int(cs or 0) + int(os_ or 0)) > 0 or elapsed > 120:
                raise HTTPException(status_code=400, detail="开赛超过 2 分钟或已有过题时不能无责取消，请使用「认输」")
        else:
            raise HTTPException(status_code=400, detail="对战已结束")

        cur.execute(
            "UPDATE duels SET status = 'cancelled', finish_reason = 'cancelled', ended_at = NOW() WHERE id = %s",
            (duel_id,),
        )
        cur.execute(DUEL_SELECT_SQL + " WHERE id = %s", (duel_id,))
        updated = cur.fetchone()
        h2h = _compute_h2h(cur, updated[4], updated[9])
        serialized = _fix_serialize_duel(updated, h2h)

    publish_duel_update(redis_client, clean, serialized)
    return {"ok": True}


@app.post("/api/v1/duels/{code}/resign")
def resign_duel(code: str, account: Dict[str, Any] = Depends(require_verified_account)):
    clean = code.strip().upper()
    hl = account["verified_handle"].lower()

    # 认输前先强制同步一次最新提交，避免刚交 AC 误判
    _poll_and_update_duel(clean, force=True)

    # 认输与 ELO 结算包进完整 ACID 事务，防止半截状态
    with get_db_tx() as (_conn, cur):
        cur.execute(DUEL_SELECT_SQL + " WHERE UPPER(code) = %s FOR UPDATE", (clean,))
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="对战不存在")
        if row[2] != "running":
            return _fix_serialize_duel(row, _compute_h2h(cur, row[4], row[9]) if row[9] else None)

        c_hl, o_hl = row[5], row[10]
        if hl not in (c_hl, o_hl):
            raise HTTPException(status_code=403, detail="只有对战双方可以认输")

        is_creator = hl == c_hl
        winner_side = "opponent" if is_creator else "creator"
        reason = "resign_creator" if is_creator else "resign_opponent"
        c_solved = int(row[23] or 0)
        o_solved = int(row[25] or 0)
        started_sec = int(row[33] or 0)
        elapsed = int(time.time()) - started_sec

        # 若开赛不足 60 秒且双方都还没过题，视为流局取消不计 ELO
        if elapsed < 60 and c_solved == 0 and o_solved == 0:
            cur.execute(
                "UPDATE duels SET status = 'cancelled', finish_reason = 'cancelled', ended_at = NOW() WHERE id = %s",
                (row[0],),
            )
        else:
            try:
                r_probs = json.loads(row[19] or "[]")
            except Exception:
                r_probs = []
            try:
                r_stand = json.loads(row[20] or "{}")
            except Exception:
                r_stand = {}
            elo_res = _settle_duel_elo_locked(
                cur,
                row[0],
                row[4],
                row[6] or "",
                int(row[7] or 0),
                row[9],
                row[11] or "",
                int(row[12] or 0),
                winner_side,
                reason,
                c_solved,
                o_solved,
                problem_count=int(row[15] or len(r_probs) or 4),
                rating_max=int(row[17] or 2000),
                problems=r_probs,
                standings=r_stand,
            )
            other_hl = o_hl if is_creator else c_hl
            other_delta = (
                elo_res["opponent_elo_after"] - elo_res["opponent_elo_before"]
                if is_creator
                else elo_res["creator_elo_after"] - elo_res["creator_elo_before"]
            )
            other_perf = elo_res.get("opponent_perf", 0) if is_creator else elo_res.get("creator_perf", 0)
            sign = f"+{other_delta}" if other_delta >= 0 else str(other_delta)
            perf_txt = f" · Perf {other_perf}" if other_perf > 0 else ""
            _push_user_notice(
                cur,
                other_hl,
                "duel_finished",
                f"🏆 对手 {account['verified_handle']} 认输，你赢得本场对战！",
                f"房间 {clean} 已结算 · Duel Rating {sign}{perf_txt}",
                {"duel_code": clean},
            )

        cur.execute(DUEL_SELECT_SQL + " WHERE id = %s", (row[0],))
        updated = cur.fetchone()
        h2h = _compute_h2h(cur, updated[4], updated[9])
        serialized = _fix_serialize_duel(updated, h2h)

    publish_duel_update(redis_client, clean, serialized)
    return serialized


# ==================== bRPC 内部调用封装（供 FSRS 变式与冲分路径规划复用） ====================
def _post_brpc_json(endpoint: str, payload: Dict[str, Any], timeout: int = 12) -> Dict[str, Any]:
    url = f"{BRPC_BASE_URL}/{endpoint.lstrip('/')}"
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json", "Accept": "application/json"},
        method="POST",
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
        return json.loads(raw) if raw else {}


def _fetch_cf_solved_timestamps(handle: str) -> Dict[str, int]:
    """从 CF user.status 拉取用户已 AC 题目的最早 AC 时间戳映射（用于计划打卡与 7 日延迟归因）。"""
    clean = (handle or "").strip()
    if not clean:
        return {}
    try:
        data = fetch_cf_api_json("user.status", {"handle": clean, "from": 1, "count": 2000}, timeout=12)
    except Exception:
        return {}
    out: Dict[str, int] = {}
    for sub in data.get("result") or []:
        if not isinstance(sub, dict) or sub.get("verdict") != "OK":
            continue
        prob = sub.get("problem") or {}
        cid = prob.get("contestId")
        idx = prob.get("index")
        if not cid or not idx:
            continue
        pid = f"{cid}{idx}".upper()
        ts = int(sub.get("creationTimeSeconds") or 0)
        if ts > 0 and (pid not in out or ts < out[pid]):
            out[pid] = ts
    return out


# ==================== FSRS-4.5 间隔重复复习与变式检验 ====================
@app.get("/api/v1/fsrs/due")
def get_fsrs_due_queue(account: Dict[str, Any] = Depends(require_account)):
    now_ts = time.time()
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                BOOKMARK_SELECT_SQL
                + " WHERE account_id = %s ORDER BY COALESCE(due_at, updated_at) ASC LIMIT 300",
                (account["id"],),
            )
            all_items = [_serialize_bookmark_row(r, now_ts) for r in cur.fetchall()]

    due_items = [x for x in all_items if x["fsrs"]["is_due"]]
    scheduled = [x for x in all_items if x["fsrs"]["reps"] > 0]
    mastered = [x for x in scheduled if x["fsrs"]["stability"] >= 14.0]
    avg_r = (
        int(round(sum(x["fsrs"]["retrievability"] for x in scheduled) * 100.0 / len(scheduled)))
        if scheduled
        else None
    )
    return {
        "due_items": due_items,
        "due_count": len(due_items),
        "scheduled_count": len(scheduled),
        "mastered_count": len(mastered),
        "avg_retrievability_pct": avg_r,
        "stuck_tag_catalog": STUCK_TAG_CATALOG,
    }


@app.post("/api/v1/fsrs/bookmarks/{problem_id}/meta")
def update_bookmark_fsrs_meta(
    problem_id: str,
    req: FsrsMetaReq,
    account: Dict[str, Any] = Depends(require_account),
):
    pid = problem_id.strip()
    mg = req.mastery_grade if req.mastery_grade in MASTERY_GRADES else "todo"
    clean_tags = [str(t).strip()[:24] for t in (req.stuck_tags or []) if str(t).strip()][:8]
    now_ts = time.time()

    with get_db_tx() as (_conn, cur):
        cur.execute(
            BOOKMARK_SELECT_SQL + " WHERE account_id = %s AND problem_id = %s FOR UPDATE",
            (account["id"], pid),
        )
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="该题目不在补题本中，请先收藏")

        init_step = init_fsrs_from_mastery(
            mg,
            int(row[13] or 0),
            float(row[11] or 0.0),
            float(row[12] or 5.0),
            int(row[14] or 0),
            str(row[15] or "new"),
            row[16],
            now_ts=now_ts,
        )
        note_val = req.note if req.note is not None else row[6]
        if init_step:
            cur.execute(
                """
                UPDATE bookmarks
                SET mastery_grade = %s,
                    stuck_tags_json = %s,
                    note = %s,
                    fsrs_stability = %s,
                    fsrs_difficulty = %s,
                    fsrs_reps = %s,
                    fsrs_lapses = %s,
                    fsrs_state = %s,
                    last_review_at = to_timestamp(%s),
                    due_at = to_timestamp(%s),
                    updated_at = NOW()
                WHERE account_id = %s AND problem_id = %s
                """,
                (
                    mg,
                    json.dumps(clean_tags, ensure_ascii=False),
                    note_val,
                    init_step["stability"],
                    init_step["difficulty"],
                    init_step["reps"],
                    init_step["lapses"],
                    init_step["state"],
                    init_step["last_review_ts"],
                    init_step["due_ts"],
                    account["id"],
                    pid,
                ),
            )
        else:
            cur.execute(
                """
                UPDATE bookmarks
                SET mastery_grade = %s,
                    stuck_tags_json = %s,
                    note = %s,
                    updated_at = NOW()
                WHERE account_id = %s AND problem_id = %s
                """,
                (mg, json.dumps(clean_tags, ensure_ascii=False), note_val, account["id"], pid),
            )

        cur.execute(
            BOOKMARK_SELECT_SQL + " WHERE account_id = %s AND problem_id = %s",
            (account["id"], pid),
        )
        updated = _serialize_bookmark_row(cur.fetchone(), now_ts)
    return {"ok": True, "bookmark": updated}


@app.post("/api/v1/fsrs/bookmarks/{problem_id}/variant")
def fetch_fsrs_variant(
    problem_id: str,
    req: FsrsVariantReq,
    account: Dict[str, Any] = Depends(require_account),
):
    """基于 Item-CF + 同题型同难度兜底，为到期复习题抽取未做过的「变式检验题」。"""
    pid = problem_id.strip()
    bm_rating = int(req.rating or 1400)
    bm_tags: List[str] = []
    hist_variants: List[str] = []
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT rating, tags_json, last_variant_id, review_history_json FROM bookmarks WHERE account_id = %s AND problem_id = %s",
                (account["id"], pid),
            )
            row = cur.fetchone()
            if row:
                if int(row[0] or 0) > 0:
                    bm_rating = int(row[0])
                bm_tags = parse_json_list(row[1])
                if row[2]:
                    hist_variants.append(str(row[2]))
                for h in parse_json_list(row[3])[-10:]:
                    if isinstance(h, dict) and h.get("variant_id"):
                        hist_variants.append(str(h["variant_id"]))

    exclude_all = list(dict.fromkeys([pid] + list(req.exclude_ids or []) + hist_variants))[:160]
    handle = (req.username or account.get("verified_handle") or account.get("cf_handle") or "").strip()
    brpc_payload: Dict[str, Any] = {
        "problem_id": pid,
        "username": handle,
        "rating": int(req.rating or bm_rating or 1400),
        "target_rating": bm_rating,
        "rating_tolerance": 200,
        "variant_mode": True,
        "count": 3,
        "tags": bm_tags[:6],
        "exclude_ids": exclude_all,
    }
    if req.client_profile:
        brpc_payload["client_profile"] = req.client_profile

    try:
        res = _post_brpc_json("Similar", brpc_payload, timeout=10)
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"变式召回引擎暂不可用: {e}")

    cands = res.get("feedList") or []
    if not cands and exclude_all:
        # 放宽历史已抽过变式排除重试一次
        brpc_payload["exclude_ids"] = [pid]
        brpc_payload["rating_tolerance"] = 350
        try:
            res = _post_brpc_json("Similar", brpc_payload, timeout=10)
            cands = res.get("feedList") or []
        except Exception:
            cands = []

    if not cands:
        raise HTTPException(status_code=404, detail="暂未找到合适的未做变式题，请直接复盘原题后打分")

    return {"ok": True, "source_problem_id": pid, "variant": cands[0], "alternatives": cands[1:3]}


@app.post("/api/v1/fsrs/bookmarks/{problem_id}/review")
def submit_fsrs_review(
    problem_id: str,
    req: FsrsReviewReq,
    account: Dict[str, Any] = Depends(require_account),
):
    """提交一次 FSRS 复习/变式检验评分，更新稳定性 S、难度 D 与下次到期时间。"""
    pid = problem_id.strip()
    now_ts = time.time()
    with get_db_tx() as (_conn, cur):
        cur.execute(
            BOOKMARK_SELECT_SQL + " WHERE account_id = %s AND problem_id = %s FOR UPDATE",
            (account["id"], pid),
        )
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="补题本中找不到该题目")

        step = fsrs_review_step(
            float(row[11] or 0.0),
            float(row[12] or 5.0),
            int(row[13] or 0),
            int(row[14] or 0),
            str(row[15] or "new"),
            row[16],
            req.rating,
            now_ts=now_ts,
        )
        history = parse_json_list(row[19])
        history.append(
            {
                "ts": int(now_ts * 1000),
                "rating": int(req.rating),
                "variant_id": (req.variant_problem_id or "").strip(),
                "interval_days": step["interval_days"],
                "stability": step["stability"],
            }
        )
        history = history[-20:]

        grade_from_review = {1: "editorial_ac", 2: "hint_ac", 3: "independent_ac", 4: "independent_ac"}[int(req.rating)]
        stuck_json = (
            json.dumps([str(t).strip()[:24] for t in req.stuck_tags if str(t).strip()][:8], ensure_ascii=False)
            if req.stuck_tags is not None
            else row[10]
        )
        note_val = req.note if req.note is not None else row[6]
        variant_id = (req.variant_problem_id or "").strip() or (row[18] or "")

        cur.execute(
            """
            UPDATE bookmarks
            SET mastery_grade = %s,
                stuck_tags_json = %s,
                note = %s,
                fsrs_stability = %s,
                fsrs_difficulty = %s,
                fsrs_reps = %s,
                fsrs_lapses = %s,
                fsrs_state = %s,
                last_review_at = to_timestamp(%s),
                due_at = to_timestamp(%s),
                last_variant_id = %s,
                review_history_json = %s,
                updated_at = NOW()
            WHERE account_id = %s AND problem_id = %s
            """,
            (
                grade_from_review,
                stuck_json,
                note_val,
                step["stability"],
                step["difficulty"],
                step["reps"],
                step["lapses"],
                step["state"],
                step["last_review_ts"],
                step["due_ts"],
                variant_id,
                json.dumps(history, ensure_ascii=False),
                account["id"],
                pid,
            ),
        )
        cur.execute(
            BOOKMARK_SELECT_SQL + " WHERE account_id = %s AND problem_id = %s",
            (account["id"], pid),
        )
        updated = _serialize_bookmark_row(cur.fetchone(), now_ts)

    return {"ok": True, "step": step, "bookmark": updated}


# ==================== 冲分路径规划器（Rating Gain Planner） ====================
@app.get("/api/v1/planner/current")
def get_current_training_plan(account: Dict[str, Any] = Depends(require_account)):
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, cf_handle, current_rating, target_tier_key, target_rating,
                       duration_days, plan_json,
                       EXTRACT(EPOCH FROM created_at)::BIGINT,
                       EXTRACT(EPOCH FROM updated_at)::BIGINT
                FROM training_plans
                WHERE account_id = %s AND status = 'active'
                ORDER BY updated_at DESC
                LIMIT 1
                """,
                (account["id"],),
            )
            row = cur.fetchone()
    if not row:
        return {"plan": None, "target_tiers": TARGET_TIERS}
    try:
        plan_obj = json.loads(row[6] or "{}")
    except Exception:
        plan_obj = {}
    return {
        "plan": {
            "id": row[0],
            "cf_handle": row[1],
            "current_rating": row[2],
            "target_tier_key": row[3],
            "target_rating": row[4],
            "duration_days": row[5],
            "created_at": row[7] * 1000,
            "updated_at": row[8] * 1000,
            **plan_obj,
        },
        "target_tiers": TARGET_TIERS,
    }


@app.post("/api/v1/planner/generate")
def generate_training_plan(
    req: PlannerGenerateReq,
    request: Request,
    account: Dict[str, Any] = Depends(require_account),
):
    enforce_rate_limit(
        redis_client,
        "planner_gen",
        account["id"],
        limit=10,
        window_sec=300,
        detail="生成冲分计划过于频繁，请稍后再试",
    )
    handle = (req.cf_handle or account.get("verified_handle") or account.get("cf_handle") or "").strip()
    cur_rating = int(req.current_rating or 1200)
    target_tier = resolve_target_tier(req.target_tier_key, cur_rating)

    # 1. 拉取动态 6 维 IRT 能力画像
    prof_payload: Dict[str, Any] = {"username": handle, "rating": cur_rating}
    if req.client_profile:
        prof_payload["client_profile"] = req.client_profile
    try:
        prof_res = _post_brpc_json("Profile", prof_payload, timeout=12)
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"画像服务暂不可用: {e}")

    # 2. 查询目标段位真实基准（tier_benchmarks）与到期 FSRS 卡片
    bench_map: Dict[str, Dict[str, Any]] = {}
    due_fsrs: List[Dict[str, Any]] = []
    with get_db() as conn:
        with conn.cursor() as cur:
            bench_tier_key = target_tier.get("bench_key") or target_tier["key"].upper()
            cur.execute(
                """
                SELECT tag, sample_count, p50, p75, mean_val
                FROM tier_benchmarks
                WHERE tier_key = %s OR LOWER(tier_key) = %s
                """,
                (bench_tier_key, target_tier["key"].lower()),
            )
            for tag_k, scnt, p50, p75, mval in cur.fetchall():
                bench_map[tag_k] = {"sample_count": scnt, "p50": p50, "p75": p75, "mean": mval}

            cur.execute(
                """
                SELECT problem_id, title, rating
                FROM bookmarks
                WHERE account_id = %s AND due_at IS NOT NULL AND due_at <= NOW()
                ORDER BY due_at ASC
                LIMIT 6
                """,
                (account["id"],),
            )
            due_fsrs = [{"id": r[0], "title": r[1], "rating": r[2]} for r in cur.fetchall()]

    analysis = analyze_roi_weaknesses(prof_res.get("tags") or [], cur_rating, target_tier, bench_map)

    solved_ids: set = set()
    if req.client_profile and isinstance(req.client_profile.get("solved_ids"), list):
        solved_ids.update(str(x) for x in req.client_profile["solved_ids"])

    has_cached_profile = bool(req.client_profile) or int(prof_res.get("total_solved") or 0) > 0

    def _fetch_echo_batch(p: Dict[str, Any]) -> List[Dict[str, Any]]:
        body = dict(p)
        if handle and has_cached_profile:
            body["username"] = handle
        if req.client_profile:
            body["client_profile"] = req.client_profile
        try:
            r = _post_brpc_json("Echo", body, timeout=10)
            return r.get("feedList") or []
        except Exception:
            return []

    plan_obj = build_structured_plan(
        analysis=analysis,
        current_rating=cur_rating,
        duration_days=req.duration_days,
        fetch_problems_fn=_fetch_echo_batch,
        due_fsrs_items=due_fsrs,
        already_excluded=solved_ids,
    )
    sync_plan_progress(plan_obj, solved_ids)

    plan_id = f"pln_{secrets.token_hex(8)}"
    with get_db_tx() as (_conn, cur):
        cur.execute(
            "UPDATE training_plans SET status = 'archived', updated_at = NOW() WHERE account_id = %s AND status = 'active'",
            (account["id"],),
        )
        cur.execute(
            """
            INSERT INTO training_plans (
                id, account_id, cf_handle, current_rating, target_tier_key,
                target_rating, duration_days, focus_tags_json, plan_json, status
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, 'active')
            """,
            (
                plan_id,
                account["id"],
                handle,
                cur_rating,
                target_tier["key"],
                int(target_tier["target_rating"]),
                int(plan_obj["duration_days"]),
                json.dumps(plan_obj["focus_tags"], ensure_ascii=False),
                json.dumps(plan_obj, ensure_ascii=False),
            ),
        )

    now_ms = int(time.time() * 1000)
    return {
        "ok": True,
        "plan": {
            "id": plan_id,
            "cf_handle": handle,
            "current_rating": cur_rating,
            "target_tier_key": target_tier["key"],
            "target_rating": int(target_tier["target_rating"]),
            "duration_days": int(plan_obj["duration_days"]),
            "created_at": now_ms,
            "updated_at": now_ms,
            **plan_obj,
        },
        "target_tiers": TARGET_TIERS,
    }


@app.post("/api/v1/planner/sync")
def sync_training_plan(
    req: PlannerSyncReq,
    account: Dict[str, Any] = Depends(require_account),
):
    with get_db_tx() as (_conn, cur):
        cur.execute(
            """
            SELECT id, cf_handle, current_rating, target_tier_key, target_rating,
                   duration_days, plan_json, EXTRACT(EPOCH FROM created_at)::BIGINT
            FROM training_plans
            WHERE account_id = %s AND status = 'active'
            ORDER BY updated_at DESC
            LIMIT 1
            FOR UPDATE
            """,
            (account["id"],),
        )
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="当前没有进行中的冲分计划")

        plan_id, handle, cur_r, tier_k, target_r, dur_days, raw_json, created_sec = row
        plan_obj = json.loads(raw_json or "{}")

        solved_set: set = set()
        if req.solved_ids is not None:
            solved_set = {str(x).strip().upper() for x in req.solved_ids if x}
        elif handle:
            solved_ts = _fetch_cf_solved_timestamps(handle)
            solved_set = set(solved_ts.keys())
            if solved_ts:
                attribute_delayed_ac(cur, handle, solved_ts)

        sync_plan_progress(plan_obj, solved_set)
        cur.execute(
            "UPDATE training_plans SET plan_json = %s, updated_at = NOW() WHERE id = %s",
            (json.dumps(plan_obj, ensure_ascii=False), plan_id),
        )

    return {
        "ok": True,
        "plan": {
            "id": plan_id,
            "cf_handle": handle,
            "current_rating": cur_r,
            "target_tier_key": tier_k,
            "target_rating": target_r,
            "duration_days": dur_days,
            "created_at": created_sec * 1000,
            "updated_at": int(time.time() * 1000),
            **plan_obj,
        },
    }


# ==================== 在线 A/B 实验埋点与 7 日延迟 AC 转化归因 ====================
@app.post("/api/v1/experiments/impressions")
def record_experiment_impressions(
    req: ExpImpressionsReq,
    authorization: Optional[str] = Header(default=None),
):
    raw_tok = extract_bearer_token(authorization)
    acc_id = ""
    handle = (req.cf_handle or "").strip()
    with get_db() as conn:
        with conn.cursor() as cur:
            if raw_tok:
                acc = find_account_by_raw_token(cur, raw_tok)
                if acc:
                    acc_id = acc["id"]
                    if not handle:
                        handle = acc.get("verified_handle") or acc.get("cf_handle") or ""
            inserted = log_impressions(
                cur,
                account_id=acc_id,
                cf_handle=handle,
                request_id=req.request_id,
                experiment_id=req.experiment_id,
                bucket=req.bucket,
                items=req.items,
            )
    return {"ok": True, "inserted": inserted}


@app.post("/api/v1/experiments/event")
def record_experiment_event(
    req: ExpEventReq,
    authorization: Optional[str] = Header(default=None),
):
    raw_tok = extract_bearer_token(authorization)
    acc_id = ""
    handle = (req.cf_handle or "").strip()
    with get_db() as conn:
        with conn.cursor() as cur:
            if raw_tok:
                acc = find_account_by_raw_token(cur, raw_tok)
                if acc:
                    acc_id = acc["id"]
                    if not handle:
                        handle = acc.get("verified_handle") or acc.get("cf_handle") or ""
            updated = log_interaction_event(
                cur,
                account_id=acc_id,
                cf_handle=handle,
                event_type=req.event_type,
                problem_id=req.problem_id,
                request_id=req.request_id or None,
            )
    return {"ok": True, "updated": updated}


@app.post("/api/v1/experiments/attribute")
def run_experiment_attribution(
    req: ExpAttributeReq,
    authorization: Optional[str] = Header(default=None),
):
    raw_tok = extract_bearer_token(authorization)
    handle = (req.cf_handle or "").strip()
    with get_db() as conn:
        with conn.cursor() as cur:
            if not handle and raw_tok:
                acc = find_account_by_raw_token(cur, raw_tok)
                if acc:
                    handle = acc.get("verified_handle") or acc.get("cf_handle") or ""
            if not handle:
                return {"ok": True, "attributed": 0}
            solved_ts = req.solved_timestamps
            if solved_ts is None:
                solved_ts = _fetch_cf_solved_timestamps(handle)
            attributed = attribute_delayed_ac(cur, handle, solved_ts or {})
    return {"ok": True, "cf_handle": handle, "attributed": attributed}


@app.get("/api/v1/experiments/summary")
def get_experiment_summary(
    experiment_id: str = DEFAULT_EXPERIMENT_ID,
    days: int = 30,
):
    with get_db() as conn:
        with conn.cursor() as cur:
            summary = compute_experiment_summary(cur, experiment_id=experiment_id, days=days)
    return summary

