"""在线 A/B 实验曝光/点击埋点与 7 日延迟 AC 转化归因。"""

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

# ==================== 在线 A/B 实验埋点与 7 日延迟 AC 转化归因 ====================
@router.post("/api/v1/experiments/impressions")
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


@router.post("/api/v1/experiments/event")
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


@router.post("/api/v1/experiments/attribute")
def run_experiment_attribution(
    req: ExpAttributeReq,
    authorization: Optional[str] = Header(default=None),
):
    raw_tok = extract_bearer_token(authorization)
    handle = (req.cf_handle or "").strip()
    with get_db() as conn:
        with conn.cursor() as cur:
            if handle == "__all_recent__":
                cur.execute(
                    """
                    SELECT DISTINCT cf_handle_lower
                    FROM rec_impressions
                    WHERE cf_handle_lower <> ''
                      AND ac_7d = FALSE
                      AND exposed_at >= NOW() - INTERVAL '14 days'
                    LIMIT 12
                    """
                )
                handles = [str(r[0]) for r in (cur.fetchall() or []) if r and r[0]]
                total_attr = 0
                scanned = 0
                for h in handles:
                    try:
                        solved_ts = _fetch_cf_solved_timestamps(h)
                        total_attr += attribute_delayed_ac(cur, h, solved_ts or {})
                        scanned += 1
                    except Exception:
                        continue
                return {
                    "ok": True,
                    "mode": "batch_recent",
                    "handles_scanned": scanned,
                    "attributed": total_attr,
                }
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


@router.get("/api/v1/experiments/summary")
def get_experiment_summary(
    experiment_id: str = DEFAULT_EXPERIMENT_ID,
    days: int = 30,
):
    with get_db() as conn:
        with conn.cursor() as cur:
            summary = compute_experiment_summary(cur, experiment_id=experiment_id, days=days)
    return summary

