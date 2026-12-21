"""账户鉴权、多设备 Sync Token、信任设备与 Codeforces CE 归属验证。"""

from fastapi import APIRouter
from core import *
from core import (
    _fetch_cf_json_gzip,
    _fetch_cf_solved_timestamps,
    _post_brpc_json,
    _push_user_notice,
    _serialize_bookmark_row,
)

router = APIRouter()

# ==================== 账户与多设备 Sync Token 鉴权 ====================
@router.post("/api/v1/auth/init")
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


@router.get("/api/v1/auth/me")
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


@router.post("/api/v1/auth/clone")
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


@router.post("/api/v1/auth/login-key")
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


@router.post("/api/v1/auth/api-key/reset")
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


@router.post("/api/v1/auth/sessions/revoke-others")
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


@router.post("/api/v1/auth/trusted/login")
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


@router.post("/api/v1/auth/trusted/forget")
def auth_trusted_forget(req: TrustedForgetReq):
    """移除本机已记住的快捷登录凭证。"""
    dh = hash_token(req.device_token.strip())
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM trusted_devices WHERE device_token_hash = %s", (dh,))
    return {"ok": True}


class LogoutReq(BaseModel):
    forget_device_token: str = Field(default="", max_length=256)


@router.post("/api/v1/auth/logout")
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
@router.post("/api/v1/auth/cf/challenge")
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


@router.post("/api/v1/auth/cf/verify")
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


