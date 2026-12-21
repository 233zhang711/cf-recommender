"""CF-Recommender Cloud API 核心基础层：配置、连接池、鉴权依赖、Pydantic 模型与跨模块公共工具。"""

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
from fastapi.responses import FileResponse, PlainTextResponse, Response, StreamingResponse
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
from observability import (
    MetricsCollector,
    build_prometheus_text,
    collect_host_metrics,
    evaluate_alerts,
)
from planner import (
    TARGET_TIERS,
    analyze_roi_weaknesses,
    build_structured_plan,
    ensure_planner_schema,
    resolve_target_tier,
    swap_plan_task,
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


metrics_collector = MetricsCollector()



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
    focus_tags: Optional[List[str]] = Field(default=None, max_length=2)
    client_profile: Optional[Dict[str, Any]] = Field(default=None)


class PlannerSwapReq(BaseModel):
    day: int = Field(..., ge=1, le=14)
    problem_id: str = Field(..., min_length=2, max_length=32)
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


