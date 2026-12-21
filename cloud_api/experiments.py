"""在线 A/B 实验曝光/交互埋点与 7 日延迟 AC 转化归因分析模块（含双比例 Z 检验与 NDCG@K）。"""

import math
import statistics
import time
from typing import Any, Dict, List, Optional, Tuple

DEFAULT_EXPERIMENT_ID = "rec_v3_gbdt_dyn_irt"
ATTRIBUTION_WINDOW_SEC = 7 * 86400
CLOCK_SKEW_GRACE_SEC = 120


def ensure_experiments_schema(cur) -> None:
    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS rec_impressions (
            id BIGSERIAL PRIMARY KEY,
            request_id TEXT NOT NULL,
            account_id TEXT NOT NULL DEFAULT '',
            cf_handle_lower TEXT NOT NULL DEFAULT '',
            experiment_id TEXT NOT NULL DEFAULT 'rec_v3_gbdt_dyn_irt',
            bucket TEXT NOT NULL DEFAULT 'B',
            problem_id TEXT NOT NULL,
            rank_pos INT NOT NULL DEFAULT 1,
            problem_rating INT NOT NULL DEFAULT 0,
            solve_prob REAL NOT NULL DEFAULT 0.5,
            exposed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            clicked BOOLEAN NOT NULL DEFAULT FALSE,
            clicked_at TIMESTAMPTZ,
            bookmarked BOOLEAN NOT NULL DEFAULT FALSE,
            skipped BOOLEAN NOT NULL DEFAULT FALSE,
            ac_7d BOOLEAN NOT NULL DEFAULT FALSE,
            ac_at TIMESTAMPTZ,
            time_to_ac_sec INT,
            UNIQUE (request_id, problem_id)
        );

        CREATE INDEX IF NOT EXISTS idx_rec_impressions_exp_bucket
            ON rec_impressions (experiment_id, bucket, exposed_at DESC);
        CREATE INDEX IF NOT EXISTS idx_rec_impressions_handle_ac
            ON rec_impressions (cf_handle_lower, ac_7d, exposed_at DESC);
        """
    )


def log_impressions(
    cur,
    account_id: str,
    cf_handle: str,
    request_id: str,
    experiment_id: str,
    bucket: str,
    items: List[Dict[str, Any]],
) -> int:
    """幂等批量记录一次推荐请求的全部曝光项（最多 20 题）。"""
    req_id = (request_id or "").strip()[:80]
    if not req_id or not items:
        return 0
    exp_id = (experiment_id or DEFAULT_EXPERIMENT_ID).strip()[:64]
    bkt = "A" if str(bucket or "").strip().upper() == "A" else "B"
    hl = (cf_handle or "").strip().lower()[:64]
    acc_id = (account_id or "").strip()[:64]

    inserted = 0
    for idx, item in enumerate(items[:20], start=1):
        pid = str(item.get("problem_id") or item.get("id") or "").strip()[:32]
        if not pid:
            continue
        rating = int(item.get("rating") or 0)
        try:
            sp = float(item.get("solve_prob") or 0.5)
        except Exception:
            sp = 0.5
        cur.execute(
            """
            INSERT INTO rec_impressions (
                request_id, account_id, cf_handle_lower, experiment_id, bucket,
                problem_id, rank_pos, problem_rating, solve_prob
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (request_id, problem_id) DO NOTHING
            """,
            (req_id, acc_id, hl, exp_id, bkt, pid, idx, rating, sp),
        )
        inserted += cur.rowcount or 0
    return inserted


def log_interaction_event(
    cur,
    account_id: str,
    cf_handle: str,
    event_type: str,
    problem_id: str,
    request_id: Optional[str] = None,
) -> int:
    """记录用户对曝光题目的点击（click）、收藏（bookmark）或跳过（skip）行为。"""
    ev = (event_type or "").strip().lower()
    pid = (problem_id or "").strip()[:32]
    if ev not in ("click", "bookmark", "skip") or not pid:
        return 0

    set_clause = {
        "click": "clicked = TRUE, clicked_at = COALESCE(clicked_at, NOW())",
        "bookmark": "bookmarked = TRUE",
        "skip": "skipped = TRUE",
    }[ev]

    req_id = (request_id or "").strip()[:80]
    if req_id:
        cur.execute(
            f"UPDATE rec_impressions SET {set_clause} WHERE request_id = %s AND problem_id = %s",
            (req_id, pid),
        )
        if (cur.rowcount or 0) > 0:
            return int(cur.rowcount or 0)

    # 未携带 request_id 时回溯该用户最近 7 天对该题的最后一次曝光
    acc_id = (account_id or "").strip()[:64]
    hl = (cf_handle or "").strip().lower()[:64]
    if not acc_id and not hl:
        return 0

    cur.execute(
        f"""
        UPDATE rec_impressions
        SET {set_clause}
        WHERE id = (
            SELECT id FROM rec_impressions
            WHERE problem_id = %s
              AND exposed_at >= NOW() - INTERVAL '7 days'
              AND ((%s <> '' AND account_id = %s) OR (%s <> '' AND cf_handle_lower = %s))
            ORDER BY exposed_at DESC
            LIMIT 1
        )
        """,
        (pid, acc_id, acc_id, hl, hl),
    )
    return int(cur.rowcount or 0)


def attribute_delayed_ac(
    cur,
    cf_handle: str,
    solved_timestamps: Dict[str, int],
) -> int:
    """
    7 日延迟 AC 转化归因（Delayed Conversion Attribution）：
    将用户 CF 真实提交中的首次 AC 时间与过去 14 天内的推荐曝光记录做时间窗口对齐
    [exposed_at - 120s, exposed_at + 7 days]，命中即记为真实 AC 转化并计算耗时。
    """
    hl = (cf_handle or "").strip().lower()[:64]
    if not hl or not solved_timestamps:
        return 0

    norm_solved: Dict[str, int] = {}
    for k, v in solved_timestamps.items():
        pid = str(k or "").strip().upper()
        try:
            ts = int(v)
        except Exception:
            continue
        if pid and ts > 0:
            # 保留该题最早一次有效 AC 时间
            if pid not in norm_solved or ts < norm_solved[pid]:
                norm_solved[pid] = ts

    if not norm_solved:
        return 0

    cur.execute(
        """
        SELECT id, problem_id, EXTRACT(EPOCH FROM exposed_at)::BIGINT
        FROM rec_impressions
        WHERE cf_handle_lower = %s
          AND ac_7d = FALSE
          AND exposed_at >= NOW() - INTERVAL '14 days'
        """,
        (hl,),
    )
    rows = cur.fetchall()
    attributed = 0
    for imp_id, pid, exp_sec in rows:
        ac_ts = norm_solved.get(str(pid or "").strip().upper())
        if ac_ts is None:
            continue
        delta = int(ac_ts) - int(exp_sec)
        if -CLOCK_SKEW_GRACE_SEC <= delta <= ATTRIBUTION_WINDOW_SEC:
            elapsed = max(0, delta)
            cur.execute(
                """
                UPDATE rec_impressions
                SET ac_7d = TRUE,
                    ac_at = to_timestamp(%s),
                    time_to_ac_sec = %s
                WHERE id = %s AND ac_7d = FALSE
                """,
                (ac_ts, elapsed, imp_id),
            )
            attributed += cur.rowcount or 0
    return attributed


def two_proportion_z_test(
    k_a: int, n_a: int, k_b: int, n_b: int
) -> Dict[str, Any]:
    """双侧双比例 Z 检验（零外部科学计算库依赖，直接用 math.erfc 计算精确 p-value）。"""
    if n_a <= 0 or n_b <= 0:
        return {"z_score": 0.0, "p_value": 1.0, "lift_abs": 0.0, "lift_rel_pct": None, "significant": False}
    p_a = k_a / float(n_a)
    p_b = k_b / float(n_b)
    p_pool = (k_a + k_b) / float(n_a + n_b)
    se = math.sqrt(max(0.0, p_pool * (1.0 - p_pool) * (1.0 / n_a + 1.0 / n_b)))
    if se <= 1e-12:
        z = 0.0
        p_val = 1.0
    else:
        z = (p_b - p_a) / se
        p_val = math.erfc(abs(z) / math.sqrt(2.0))
    lift_rel = round(((p_b - p_a) / p_a) * 100.0, 2) if p_a > 1e-9 else None
    return {
        "z_score": round(z, 3),
        "p_value": round(p_val, 4),
        "lift_abs": round((p_b - p_a) * 100.0, 2),
        "lift_rel_pct": lift_rel,
        "significant": bool(p_val < 0.05 and n_a >= 20 and n_b >= 20),
    }


def compute_ndcg_at_k(ranked_gains: List[int], k: int = 6) -> float:
    """计算单次推荐列表的 NDCG@K（相关性分档：7日AC=3，收藏=2，点击=1，无交互/跳过=0）。"""
    if not ranked_gains:
        return 0.0
    top = ranked_gains[:k]
    dcg = sum(((2 ** g) - 1.0) / math.log2(i + 2.0) for i, g in enumerate(top))
    ideal = sorted(top, reverse=True)
    idcg = sum(((2 ** g) - 1.0) / math.log2(i + 2.0) for i, g in enumerate(ideal))
    return (dcg / idcg) if idcg > 0.0 else 0.0


def compute_experiment_summary(
    cur,
    experiment_id: str = DEFAULT_EXPERIMENT_ID,
    days: int = 30,
) -> Dict[str, Any]:
    """汇总 A/B 两个分桶的线上曝光、点击、收藏、跳过、7 日真实 AC 转化率、NDCG@6 与显著性检验。"""
    exp_id = (experiment_id or DEFAULT_EXPERIMENT_ID).strip()[:64]
    win_days = max(1, min(365, int(days or 30)))

    available_experiments: List[Dict[str, Any]] = []
    try:
        cur.execute(
            """
            SELECT experiment_id, COUNT(*)::BIGINT, COUNT(DISTINCT request_id)::BIGINT
            FROM rec_impressions
            GROUP BY experiment_id
            ORDER BY MAX(exposed_at) DESC
            LIMIT 20
            """
        )
        for row in cur.fetchall() or []:
            if row and row[0]:
                available_experiments.append(
                    {
                        "experiment_id": str(row[0]),
                        "impressions": int(row[1] or 0),
                        "requests": int(row[2] or 0),
                    }
                )
    except Exception:
        available_experiments = []

    if exp_id.lower() == "all":
        cur.execute(
            """
            SELECT bucket, request_id, cf_handle_lower, rank_pos,
                   clicked, bookmarked, skipped, ac_7d, time_to_ac_sec
            FROM rec_impressions
            WHERE exposed_at >= NOW() - (%s || ' days')::INTERVAL
            ORDER BY request_id, rank_pos ASC
            """,
            (str(win_days),),
        )
    else:
        cur.execute(
            """
            SELECT bucket, request_id, cf_handle_lower, rank_pos,
                   clicked, bookmarked, skipped, ac_7d, time_to_ac_sec
            FROM rec_impressions
            WHERE experiment_id = %s
              AND exposed_at >= NOW() - (%s || ' days')::INTERVAL
            ORDER BY request_id, rank_pos ASC
            """,
            (exp_id, str(win_days)),
        )
    rows = cur.fetchall()

    buckets: Dict[str, Dict[str, Any]] = {}
    for bkt_key in ("A", "B"):
        buckets[bkt_key] = {
            "bucket": bkt_key,
            "label": (
                "对照组 A（静态等权 IRT 基线）"
                if bkt_key == "A"
                else "实验组 B（动态衰减 IRT + GBDT 精排 + 行为反馈）"
            ),
            "impressions": 0,
            "requests": set(),
            "users": set(),
            "clicks": 0,
            "bookmarks": 0,
            "skips": 0,
            "ac_7d": 0,
            "ac_times": [],
            "req_gains": {},
        }

    for bkt, req_id, hl, rank_pos, clicked, bookmarked, skipped, ac_7d, t_ac in rows:
        key = "A" if str(bkt).upper() == "A" else "B"
        st = buckets[key]
        st["impressions"] += 1
        st["requests"].add(req_id)
        if hl:
            st["users"].add(hl)
        if clicked:
            st["clicks"] += 1
        if bookmarked:
            st["bookmarks"] += 1
        if skipped:
            st["skips"] += 1
        if ac_7d:
            st["ac_7d"] += 1
            if t_ac is not None and int(t_ac) >= 0:
                st["ac_times"].append(int(t_ac))
        gain = 3 if ac_7d else (2 if bookmarked else (1 if clicked else 0))
        st["req_gains"].setdefault(req_id, []).append(gain)

    out_buckets: Dict[str, Dict[str, Any]] = {}
    for key in ("A", "B"):
        st = buckets[key]
        n = st["impressions"]
        # 仅在有至少一次正向反馈的请求上统计排序质量 NDCG@6
        ndcg_vals = [
            compute_ndcg_at_k(gains, 6)
            for gains in st["req_gains"].values()
            if any(g > 0 for g in gains)
        ]
        out_buckets[key] = {
            "bucket": key,
            "label": st["label"],
            "impressions": n,
            "requests": len(st["requests"]),
            "unique_users": len(st["users"]),
            "clicks": st["clicks"],
            "bookmarks": st["bookmarks"],
            "skips": st["skips"],
            "ac_7d_count": st["ac_7d"],
            "ctr_pct": round((st["clicks"] * 100.0) / n, 2) if n > 0 else 0.0,
            "bookmark_rate_pct": round((st["bookmarks"] * 100.0) / n, 2) if n > 0 else 0.0,
            "skip_rate_pct": round((st["skips"] * 100.0) / n, 2) if n > 0 else 0.0,
            "ac_7d_rate_pct": round((st["ac_7d"] * 100.0) / n, 2) if n > 0 else 0.0,
            "ndcg_at_6": round(sum(ndcg_vals) / len(ndcg_vals), 4) if ndcg_vals else 0.0,
            "median_time_to_ac_min": round(statistics.median(st["ac_times"]) / 60.0, 1) if st["ac_times"] else None,
        }

    a = out_buckets["A"]
    b = out_buckets["B"]
    return {
        "experiment_id": exp_id,
        "default_experiment_id": DEFAULT_EXPERIMENT_ID,
        "available_experiments": available_experiments,
        "window_days": win_days,
        "generated_at_ms": int(time.time() * 1000),
        "buckets": out_buckets,
        "significance": {
            "ac_7d": two_proportion_z_test(a["ac_7d_count"], a["impressions"], b["ac_7d_count"], b["impressions"]),
            "ctr": two_proportion_z_test(a["clicks"], a["impressions"], b["clicks"], b["impressions"]),
            "skip": two_proportion_z_test(a["skips"], a["impressions"], b["skips"], b["impressions"]),
        },
    }
