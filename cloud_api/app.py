import base64
import hashlib
import json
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
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field

APP_ENV = (os.getenv("APP_ENV", "prod") or "prod").strip().lower()
DATABASE_URL = os.getenv("DATABASE_URL", "")
REDIS_URL = os.getenv("REDIS_URL", "redis://127.0.0.1:6379/0")
FEEDBACK_ADMIN_KEY = os.getenv("FEEDBACK_ADMIN_KEY", "").strip()
FEEDBACK_UPLOAD_DIR = os.getenv("FEEDBACK_UPLOAD_DIR", "/opt/cf-recommender/feedback_uploads")
MAX_SCREENSHOTS_PER_FEEDBACK = 3
MAX_SCREENSHOT_BYTES = 900 * 1024
DATA_IMAGE_RE = re.compile(r"^data:image/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$", re.IGNORECASE)
ROOM_TTL_SECONDS = 24 * 3600
FEEDBACK_RATE_LIMIT = 5
FEEDBACK_RATE_WINDOW = 600
CHALLENGE_TTL_SECONDS = 300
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

                CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_verified_handle_lower
                    ON accounts (verified_handle_lower)
                    WHERE verified_handle_lower IS NOT NULL AND verified_handle_lower <> '';

                CREATE TABLE IF NOT EXISTS account_tokens (
                    token_hash TEXT PRIMARY KEY,
                    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                    device_label TEXT NOT NULL DEFAULT '',
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );

                CREATE INDEX IF NOT EXISTS idx_account_tokens_account_id
                    ON account_tokens (account_id);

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
                """
            )


def find_account_by_raw_token(cur, raw_token: str) -> Optional[Dict[str, Any]]:
    if not raw_token:
        return None
    th = hash_token(raw_token)
    cur.execute(
        """
        SELECT a.id, a.cf_handle, a.verified_handle
        FROM account_tokens t
        JOIN accounts a ON a.id = t.account_id
        WHERE t.token_hash = %s
        """,
        (th,),
    )
    row = cur.fetchone()
    if row:
        cur.execute("UPDATE account_tokens SET last_used_at = NOW() WHERE token_hash = %s", (th,))
        return {
            "id": row[0],
            "cf_handle": row[1] or "",
            "verified_handle": row[2] or "",
            "is_verified": bool(row[2]),
            "token_hash": th,
        }
    return None


def issue_device_token(cur, account_id: str, device_label: str = "web") -> str:
    raw_token = f"cfrec_{secrets.token_urlsafe(24)}"
    th = hash_token(raw_token)
    cur.execute(
        """
        INSERT INTO account_tokens (token_hash, account_id, device_label)
        VALUES (%s, %s, %s)
        """,
        (th, account_id, (device_label or "web")[:32]),
    )
    return raw_token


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
            cur.execute("SELECT COUNT(*) FROM account_tokens WHERE account_id = %s", (account["id"],))
            device_count = int(cur.fetchone()[0])
            cur.execute("SELECT COUNT(*) FROM bookmarks WHERE account_id = %s", (account["id"],))
            bookmark_count = int(cur.fetchone()[0])
    return {
        "account_id": account["id"],
        "cf_handle": account["verified_handle"] or account["cf_handle"],
        "verified_handle": account["verified_handle"],
        "is_verified": account["is_verified"],
        "device_count": device_count,
        "bookmark_count": bookmark_count,
    }


@app.post("/api/v1/auth/logout")
def auth_logout(account: Dict[str, Any] = Depends(require_account)):
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM account_tokens WHERE token_hash = %s", (account["token_hash"],))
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

                new_token = issue_device_token(cur, target_account_id, req.device_label)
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
                    new_token = caller_raw or issue_device_token(cur, target_account_id, req.device_label)
                    mode = "bound"
                else:
                    target_account_id = f"acc_{secrets.token_hex(8)}"
                    new_token = f"cfrec_{secrets.token_urlsafe(24)}"
                    th = hash_token(new_token)
                    cur.execute(
                        """
                        INSERT INTO accounts (id, cf_handle, token_hash, verified_handle, verified_handle_lower, verified_at)
                        VALUES (%s, %s, %s, %s, %s, NOW())
                        """,
                        (target_account_id, handle, th, handle, handle_lower),
                    )
                    cur.execute(
                        "INSERT INTO account_tokens (token_hash, account_id, device_label) VALUES (%s, %s, %s)",
                        (th, target_account_id, (req.device_label or "web")[:32]),
                    )
                    mode = "created"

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
