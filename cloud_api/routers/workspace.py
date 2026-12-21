"""云端收藏夹、跳过列表、工作台全量同步与团队 6 位短码模拟赛房间。"""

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

@router.get("/api/v1/bookmarks")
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


@router.post("/api/v1/bookmarks")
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


@router.delete("/api/v1/bookmarks/{problem_id}")
def delete_bookmark(problem_id: str, account: Dict[str, Any] = Depends(require_account)):
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM bookmarks WHERE account_id = %s AND problem_id = %s",
                (account["id"], problem_id.strip()),
            )
    return {"ok": True, "problem_id": problem_id.strip()}


# ==================== 云端跳过列表（PostgreSQL） ====================
@router.get("/api/v1/skips")
def list_skips(account: Dict[str, Any] = Depends(require_account)):
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT problem_id FROM skips WHERE account_id = %s ORDER BY created_at DESC LIMIT 500",
                (account["id"],),
            )
            return {"problem_ids": [r[0] for r in cur.fetchall()]}


@router.post("/api/v1/skips")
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


@router.delete("/api/v1/skips")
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


@router.get("/api/v1/workspace")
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


@router.put("/api/v1/workspace")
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


@router.post("/api/v1/rooms")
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


@router.get("/api/v1/rooms/{code}")
def get_room(code: str):
    clean = code.strip().upper()
    if not clean or len(clean) > 12:
        raise HTTPException(status_code=400, detail="Invalid room code")
    raw = redis_client.get(f"cf:room:{clean}")
    if not raw:
        raise HTTPException(status_code=404, detail="房间不存在或已超过 24 小时过期")
    return json.loads(raw)


@router.post("/api/v1/rooms/{code}/start")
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


