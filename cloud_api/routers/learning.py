"""FSRS-4.5 间隔重复变式复习与冲分路线图（生成/换题/打卡）。"""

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

# ==================== FSRS-4.5 间隔重复复习与变式检验 ====================
@router.get("/api/v1/fsrs/due")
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


@router.post("/api/v1/fsrs/bookmarks/{problem_id}/meta")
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


@router.post("/api/v1/fsrs/bookmarks/{problem_id}/variant")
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


@router.post("/api/v1/fsrs/bookmarks/{problem_id}/review")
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
@router.get("/api/v1/planner/current")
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


@router.post("/api/v1/planner/generate")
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

    analysis = analyze_roi_weaknesses(
        prof_res.get("tags") or [],
        cur_rating,
        target_tier,
        bench_map,
        custom_focus_tags=req.focus_tags,
    )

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


@router.post("/api/v1/planner/swap")
def swap_training_plan_task(
    req: PlannerSwapReq,
    account: Dict[str, Any] = Depends(require_account),
):
    enforce_rate_limit(
        redis_client,
        "planner_swap",
        account["id"],
        limit=30,
        window_sec=300,
        detail="换题过于频繁，请稍后再试",
    )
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

        solved_ids: set = set()
        if req.client_profile and isinstance(req.client_profile.get("solved_ids"), list):
            solved_ids.update(str(x) for x in req.client_profile["solved_ids"])

        def _fetch_swap_batch(p: Dict[str, Any]) -> List[Dict[str, Any]]:
            body = dict(p)
            if handle:
                body["username"] = handle
            if req.client_profile:
                body["client_profile"] = req.client_profile
            try:
                r = _post_brpc_json("Echo", body, timeout=10)
                return r.get("feedList") or []
            except Exception:
                return []

        plan_obj, replacement = swap_plan_task(
            plan_obj=plan_obj,
            day_num=req.day,
            old_problem_id=req.problem_id,
            fetch_problems_fn=_fetch_swap_batch,
            already_excluded=solved_ids,
        )
        if not replacement:
            raise HTTPException(status_code=404, detail="暂未找到同专题同难度的新替代题")

        cur.execute(
            "UPDATE training_plans SET plan_json = %s, updated_at = NOW() WHERE id = %s",
            (json.dumps(plan_obj, ensure_ascii=False), plan_id),
        )

    return {
        "ok": True,
        "replacement": replacement,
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


@router.post("/api/v1/planner/sync")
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


