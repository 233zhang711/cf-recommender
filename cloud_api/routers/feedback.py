"""用户反馈提交、诊断快照脱敏与管理员反馈处理。"""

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


@router.post("/api/v1/feedback")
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


@router.get("/api/v1/admin/feedback")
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


@router.get("/api/v1/admin/feedback/{feedback_id}")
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


@router.get("/api/v1/admin/feedback/{feedback_id}/image/{idx}")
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


@router.patch("/api/v1/admin/feedback/{feedback_id}")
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


