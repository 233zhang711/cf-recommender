"""集训队/组织管理、站内邀请通知与队内 4 大榜单。"""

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
@router.get("/api/v1/inbox")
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


@router.post("/api/v1/inbox/read")
def mark_inbox_read(account: Dict[str, Any] = Depends(require_verified_account)):
    hl = account["verified_handle"].lower()
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE user_notifications SET is_read = TRUE WHERE target_handle_lower = %s AND is_read = FALSE",
                (hl,),
            )
    return {"ok": True}


@router.post("/api/v1/invitations/{inv_id}/respond")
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
@router.get("/api/v1/orgs")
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


@router.post("/api/v1/orgs")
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


@router.get("/api/v1/orgs/{id_or_code}")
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


@router.patch("/api/v1/orgs/{org_id}")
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


@router.delete("/api/v1/orgs/{org_id}")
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


@router.post("/api/v1/orgs/{id_or_code}/join-by-link")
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


@router.post("/api/v1/orgs/{org_id}/invite")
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


@router.delete("/api/v1/orgs/{org_id}/invitations/{inv_id}")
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


@router.patch("/api/v1/orgs/{org_id}/members/{target_account_id}")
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


@router.delete("/api/v1/orgs/{org_id}/members/{target_account_id}")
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


@router.post("/api/v1/orgs/{org_id}/transfer")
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
@router.post("/api/v1/orgs/{id_or_code}/refresh")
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


