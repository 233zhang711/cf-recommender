"""冲分路径规划器（Rating Gain Planner）：基于 tier_benchmarks 与动态 6 维 IRT 生成 7/14 天结构化训练计划。"""

import json
import math
from typing import Any, Callable, Dict, List, Optional, Set, Tuple

TARGET_TIERS: List[Dict[str, Any]] = [
    {"key": "pupil", "bench_key": "PP", "name": "绿名 (Pupil)", "min_rating": 1200, "target_rating": 1250},
    {"key": "specialist", "bench_key": "SP", "name": "青名 (Specialist)", "min_rating": 1400, "target_rating": 1450},
    {"key": "expert", "bench_key": "EX", "name": "蓝名 (Expert)", "min_rating": 1600, "target_rating": 1650},
    {"key": "cm", "bench_key": "CM", "name": "紫名 (Candidate Master)", "min_rating": 1900, "target_rating": 1920},
    {"key": "master", "bench_key": "MS", "name": "黄名 (Master)", "min_rating": 2100, "target_rating": 2120},
    {"key": "im", "bench_key": "IM", "name": "橙名 (Intl Master)", "min_rating": 2300, "target_rating": 2320},
    {"key": "gm", "bench_key": "GM", "name": "红名 (Grandmaster)", "min_rating": 2400, "target_rating": 2450},
]

# CF 竞赛高频核心专题及其 ROI 权重（与能力诊断 6 维雷达口径一致）
PLANNER_AXES: List[Dict[str, Any]] = [
    {"tag": "dp", "alt_tag": None, "zh": "动态规划", "bench_key": "dp", "freq_weight": 1.22, "prereqs": ["greedy", "math"]},
    {"tag": "greedy", "alt_tag": "constructive algorithms", "zh": "贪心与构造", "bench_key": "__axis_greedy__", "freq_weight": 1.18, "prereqs": ["sortings", "implementation"]},
    {"tag": "graphs", "alt_tag": "trees", "zh": "图论与树", "bench_key": "__axis_graphs__", "freq_weight": 1.16, "prereqs": ["dfs and similar", "trees"]},
    {"tag": "data structures", "alt_tag": None, "zh": "数据结构", "bench_key": "data structures", "freq_weight": 1.15, "prereqs": ["binary search", "sortings"]},
    {"tag": "math", "alt_tag": "number theory", "zh": "数学与数论", "bench_key": "math", "freq_weight": 1.12, "prereqs": ["number theory", "combinatorics"]},
    {"tag": "binary search", "alt_tag": None, "zh": "二分与双指针", "bench_key": "binary search", "freq_weight": 1.08, "prereqs": ["two pointers", "sortings"]},
]

TAG_ZH: Dict[str, str] = {
    "dp": "动态规划",
    "greedy": "贪心",
    "graphs": "图论",
    "trees": "树论",
    "data structures": "数据结构",
    "binary search": "二分查找",
    "math": "数学",
    "constructive algorithms": "构造",
    "number theory": "数论",
    "combinatorics": "组合数学",
    "dfs and similar": "DFS / 搜索",
    "sortings": "排序",
    "implementation": "模拟实现",
    "two pointers": "双指针",
}


def pick_default_target_tier(current_rating: int) -> Dict[str, Any]:
    r = max(800, int(current_rating or 1200))
    for t in TARGET_TIERS:
        if t["min_rating"] > r + 40:
            return t
    return TARGET_TIERS[-1]


def resolve_target_tier(tier_key: Optional[str], current_rating: int) -> Dict[str, Any]:
    if tier_key:
        clean = tier_key.strip().lower()
        for t in TARGET_TIERS:
            if t["key"] == clean:
                return t
    return pick_default_target_tier(current_rating)


def analyze_roi_weaknesses(
    profile_tags: List[Dict[str, Any]],
    current_rating: int,
    target_tier: Dict[str, Any],
    tier_bench_map: Optional[Dict[str, Dict[str, Any]]] = None,
    custom_focus_tags: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """
    结合目标段位真实基准（tier_benchmarks）与选手动态 6 维 IRT 能力值，
    按「距目标段位中位差距 + 相对个人短板落差 × 竞赛出题频率 × 卡壳/动量因子」精准锁定冲分 ROI 最高的 2 个弱项。
    """
    tag_map: Dict[str, Dict[str, Any]] = {}
    for item in profile_tags or []:
        if isinstance(item, dict) and item.get("tag"):
            tag_map[str(item["tag"])] = item

    target_r = int(target_tier["target_rating"])
    bench = tier_bench_map or {}
    raw_axes: List[Dict[str, Any]] = []

    for ax in PLANNER_AXES:
        t = ax["tag"]
        alt_t = ax.get("alt_tag")
        info = tag_map.get(t, {})
        alt_info = tag_map.get(alt_t, {}) if alt_t else {}

        # 与 Donk 6 维雷达保持同口径：复合轴按主/副专题题量加权合成
        s1 = int(info.get("solved") or 0)
        s2 = int(alt_info.get("solved") or 0) if alt_t else 0
        th1 = int(info.get("theta") or max(800, current_rating - 100))
        if alt_t and alt_info and s2 > 0:
            th2 = int(alt_info.get("theta") or th1)
            theta = int(round((th1 * max(1, s1) + th2 * s2) / float(max(1, s1) + s2)))
            momentum = int(round((int(info.get("momentum") or 0) + int(alt_info.get("momentum") or 0)) / 2.0))
        else:
            theta = th1
            momentum = int(info.get("momentum") or 0)
        solved = s1 + s2
        struggled = bool(info.get("struggled") or (alt_info.get("struggled") if alt_t else False))

        # 优先使用目标段位真实采样基准 p50；无样本时用目标段位 + 常见 IRT 校准偏移估算
        b_entry = bench.get(ax["bench_key"]) or bench.get(t) or {}
        b_samples = int(b_entry.get("sample_count") or 0)
        target_p50 = (
            int(round(float(b_entry["p50"])))
            if b_samples >= 3 and b_entry.get("p50")
            else int(round(target_r + 320))
        )

        raw_axes.append(
            {
                "tag": t,
                "zh": ax["zh"],
                "theta": theta,
                "momentum": momentum,
                "target_p50": target_p50,
                "signed_gap": target_p50 - theta,
                "gap": max(0, target_p50 - theta),
                "solved": solved,
                "struggled": struggled,
                "freq_weight": ax["freq_weight"],
                "prereqs": list(ax["prereqs"]),
                "bench_samples": b_samples,
            }
        )

    avg_theta = sum(x["theta"] for x in raw_axes) / float(max(1, len(raw_axes)))
    axis_reports: List[Dict[str, Any]] = []
    for x in raw_axes:
        # 既看距目标段位中位数的差距，也看相对个人均值的相对短板，绝不把个人最强项错选成短板
        rel_deficit = max(0.0, avg_theta - x["theta"])
        effective_gap = max(0.0, float(x["signed_gap"])) + 0.55 * rel_deficit
        # 若所有轴均超目标段位，仍严格按“相对最低 θ 轴”排序
        base_signal = effective_gap + max(0.0, 200.0 - max(0.0, float(-x["signed_gap"]))) * 0.15
        struggle_boost = 1.25 if x["struggled"] else 1.0
        rust_boost = 1.12 if x["momentum"] <= -35 else 1.0
        volume_boost = 1.15 if x["solved"] < 15 else 1.0
        roi_score = round((base_signal + 25.0) * x["freq_weight"] * struggle_boost * rust_boost * volume_boost, 1)
        axis_reports.append({**x, "roi_score": roi_score})

    axis_reports.sort(key=lambda x: (-x["roi_score"], x["theta"]))

    # 支持用户显式指定 1~2 个主攻专题（仍保留完整 6 维诊断明细）
    picked_focus: List[Dict[str, Any]] = []
    if custom_focus_tags:
        by_tag = {a["tag"]: a for a in axis_reports}
        for raw_t in custom_focus_tags:
            t_norm = str(raw_t or "").strip().lower()
            if t_norm in by_tag and by_tag[t_norm] not in picked_focus:
                picked_focus.append(by_tag[t_norm])
            if len(picked_focus) >= 2:
                break
    for a in axis_reports:
        if len(picked_focus) >= 2:
            break
        if a not in picked_focus:
            picked_focus.append(a)
    focus = picked_focus[:2]
    prereq_tags: List[str] = []
    for f in focus:
        for p in f["prereqs"]:
            if p not in prereq_tags and p not in [x["tag"] for x in focus]:
                prereq_tags.append(p)

    return {
        "target_tier": target_tier,
        "axis_reports": axis_reports,
        "focus_tags": [f["tag"] for f in focus],
        "focus_details": focus,
        "prereq_tags": prereq_tags[:3],
    }


def build_structured_plan(
    analysis: Dict[str, Any],
    current_rating: int,
    duration_days: int,
    fetch_problems_fn: Callable[[Dict[str, Any]], List[Dict[str, Any]]],
    due_fsrs_items: Optional[List[Dict[str, Any]]] = None,
    already_excluded: Optional[Set[str]] = None,
) -> Dict[str, Any]:
    """
    生成 7 天或 14 天结构化冲分计划（严格难度区间护栏，杜绝 800 分水题或跨段超纲红题）：
      - Phase 1（前 2 天）：前置基础巩固与 1A 手感热身（cur_r - 100 ~ cur_r + 100）
      - Phase 2（中间爬坡期）：针对 Top-2 高 ROI 短板从 cur_r 阶梯爬坡至 target_r + 100
      - Phase 3（最后 1~2 天）：贴近目标段位实战验收（cur_r ~ target_r + 150）+ FSRS 变式复盘
    """
    days_total = 14 if int(duration_days or 7) >= 14 else 7
    focus_details = analysis["focus_details"]
    focus_tags = analysis["focus_tags"] or ["dp", "graphs"]
    prereq_tags = analysis["prereq_tags"] or ["binary search", "sortings"]
    target_r = max(current_rating + 100, int(analysis["target_tier"]["target_rating"]))
    cur_r = max(800, int(current_rating or 1200))

    used_ids: Set[str] = set(already_excluded or set())
    day_schedule: List[Dict[str, Any]] = []

    axis_tag_map: Dict[str, List[str]] = {
        "dp": ["dp"],
        "greedy": ["greedy", "constructive algorithms"],
        "graphs": ["graphs", "trees"],
        "data structures": ["data structures"],
        "math": ["math", "number theory", "combinatorics"],
        "binary search": ["binary search", "two pointers"],
    }

    def _axis_query_tags(tag_key: str) -> List[str]:
        return list(axis_tag_map.get(tag_key, [tag_key]))

    def _pull_batch(
        tags: List[str],
        rating_center: int,
        band_half: int,
        diff_mode: str,
        count: int,
        required_tags: Optional[Set[str]] = None,
    ) -> List[Dict[str, Any]]:
        center = int(max(800, min(3200, round(rating_center / 100.0) * 100)))
        lo = max(800, center - band_half)
        hi = min(3400, center + band_half)
        req_norm = {t.strip().lower() for t in (required_tags or set()) if t}
        picked: List[Dict[str, Any]] = []

        # 先按精准难度带 [lo, hi] + 严格专题标签拉题；不足时适度放宽至 ±(band_half+100)，严禁低分水题/跨专题串题混入
        for slack in (0, 100):
            if len(picked) >= count:
                break
            cur_lo = max(max(800, cur_r - 250), lo - slack)
            cur_hi = min(min(3400, target_r + 250), hi + slack)
            payload = {
                "rating": center,
                "min_offset": cur_lo - center,
                "max_offset": cur_hi - center,
                "count": max(count * 4, 10),
                "difficulty_mode": diff_mode,
                "tags": tags,
                "min_contest_id": 1200,
                "exclude_ids": list(used_ids)[:300],
            }
            raw_items = fetch_problems_fn(payload) or []
            for it in raw_items:
                pid = str(it.get("id") or "").strip()
                pr = int(it.get("rating") or 0)
                if not pid or pid in used_ids:
                    continue
                if pr < cur_lo or pr > cur_hi:
                    continue
                item_tags = [str(x).strip() for x in (it.get("tag") or []) if x]
                if req_norm:
                    item_tag_set = {x.lower() for x in item_tags}
                    if not (item_tag_set & req_norm):
                        continue
                used_ids.add(pid)
                picked.append(
                    {
                        "id": pid,
                        "title": it.get("title") or pid,
                        "url": it.get("url") or "",
                        "rating": pr,
                        "tag": item_tags[:5],
                        "reason": it.get("reason") or "",
                        "solved": False,
                    }
                )
                if len(picked) >= count:
                    break
        return picked

    p1_end = 2
    p3_start = days_total if days_total == 7 else days_total - 1
    ramp_days = max(1, p3_start - p1_end - 1)

    f0 = focus_details[0] if focus_details else {"tag": focus_tags[0], "zh": TAG_ZH.get(focus_tags[0], focus_tags[0]), "theta": cur_r}
    f1 = focus_details[1] if len(focus_details) > 1 else f0

    for d in range(1, days_total + 1):
        if d <= p1_end:
            phase = "foundation"
            phase_label = "基础巩固"
            target_focus = f0 if d == 1 else f1
            q_tags = _axis_query_tags(target_focus["tag"])
            r_center = max(800, int(round(cur_r / 100.0) * 100))
            tasks = _pull_batch(q_tags, r_center, 150, "easy", 2, required_tags=set(q_tags))
            goal = f"夯实 {target_focus['zh']} 核心套路（{max(800, r_center - 100)}–{r_center + 100}）"
        elif d < p3_start:
            phase = "climb"
            phase_label = "专项爬坡"
            progress = (d - p1_end) / float(ramp_days + 1)
            target_focus = f0 if ((d - p1_end) % 2 == 1) else f1
            q_tags = _axis_query_tags(target_focus["tag"])
            start_r = cur_r
            end_r = min(3300, target_r + 100)
            r_center = int(round((start_r + progress * (end_r - start_r)) / 100.0) * 100)
            diff_mode = "moderate" if progress < 0.72 else "hard"
            tasks = _pull_batch(q_tags, r_center, 100, diff_mode, 2, required_tags=set(q_tags))
            goal = f"{target_focus['zh']} 专项难度爬坡（目标 ~{r_center}）"
        else:
            phase = "checkpoint"
            phase_label = "综合验收"
            r_center = int(round((0.30 * cur_r + 0.70 * target_r) / 100.0) * 100)
            q0 = _axis_query_tags(f0["tag"])
            q1 = _axis_query_tags(f1["tag"])
            need_total = 3 if d == days_total else 2
            tasks = _pull_batch(q0, r_center, 150, "moderate", 1, required_tags=set(q0))
            tasks.extend(_pull_batch(q1, r_center, 150, "moderate", 1, required_tags=set(q1)))
            if len(tasks) < need_total:
                both_q = list(dict.fromkeys(q0 + q1))
                tasks.extend(_pull_batch(both_q, r_center, 150, "moderate", need_total - len(tasks), required_tags=set(both_q)))
            goal = f"90 分钟综合限时自测（目标 ~{r_center}）"

        # 极端兜底：若严格专题标签在全库仍不足 2 题，先用本专题自带前置标签补齐，最后再放宽
        if len(tasks) < 2:
            fallback_tags = list(target_focus.get("prereqs") or []) if d < p3_start else []
            if fallback_tags:
                tasks.extend(_pull_batch(fallback_tags, r_center, 150, "moderate", 2 - len(tasks), required_tags=set(fallback_tags)))
        if len(tasks) < 2:
            extra = _pull_batch([], r_center, 150, "moderate", 2 - len(tasks))
            tasks.extend(extra)

        day_schedule.append(
            {
                "day": d,
                "phase": phase,
                "phase_label": phase_label,
                "goal": goal,
                "focus_tag": target_focus["tag"] if d < p3_start else "+".join(focus_tags[:2]),
                "tasks": tasks,
            }
        )

    fsrs_reminders = [
        {"id": x.get("id"), "title": x.get("title"), "rating": x.get("rating")}
        for x in (due_fsrs_items or [])[:4]
        if x.get("id")
    ]

    return {
        "duration_days": days_total,
        "current_rating": cur_r,
        "target_tier": analysis["target_tier"],
        "focus_tags": focus_tags,
        "focus_details": focus_details,
        "prereq_tags": prereq_tags,
        "axis_reports": analysis["axis_reports"],
        "days": day_schedule,
        "fsrs_reminders": fsrs_reminders,
    }


def swap_plan_task(
    plan_obj: Dict[str, Any],
    day_num: int,
    old_problem_id: str,
    fetch_problems_fn: Callable[[Dict[str, Any]], List[Dict[str, Any]]],
    already_excluded: Optional[Set[str]] = None,
) -> Tuple[Dict[str, Any], Optional[Dict[str, Any]]]:
    """
    单题局部换题：在不重置整份 7/14 天计划的前提下，将指定日期的某一道题替换为同专题、同难度带的新题。
    """
    days = plan_obj.get("days") or []
    target_day = None
    for d in days:
        if int(d.get("day") or 0) == int(day_num):
            target_day = d
            break
    if not target_day:
        return plan_obj, None

    tasks = target_day.get("tasks") or []
    old_idx = -1
    old_task = None
    old_norm = str(old_problem_id or "").strip().upper()
    for i, t in enumerate(tasks):
        if str(t.get("id") or "").strip().upper() == old_norm:
            old_idx = i
            old_task = t
            break
    if old_idx < 0 or not old_task:
        return plan_obj, None

    axis_tag_map: Dict[str, List[str]] = {
        "dp": ["dp"],
        "greedy": ["greedy", "constructive algorithms"],
        "graphs": ["graphs", "trees"],
        "data structures": ["data structures"],
        "math": ["math", "number theory", "combinatorics"],
        "binary search": ["binary search", "two pointers"],
    }

    # 排除整份计划内全部已有题 + 历史换掉的题 + 用户已 AC 题
    used_ids: Set[str] = set(already_excluded or set())
    for d in days:
        for t in d.get("tasks") or []:
            pid = str(t.get("id") or "").strip()
            if pid:
                used_ids.add(pid)
                used_ids.add(pid.upper())
    used_ids.add(str(old_task.get("id") or "").strip())
    used_ids.add(old_norm)

    focus_raw = str(target_day.get("focus_tag") or "").strip()
    focus_parts = [x.strip() for x in focus_raw.split("+") if x.strip()]
    q_tags: List[str] = []
    for fp in focus_parts:
        for mapped in axis_tag_map.get(fp, [fp]):
            if mapped not in q_tags:
                q_tags.append(mapped)
    req_norm = {x.lower() for x in q_tags}

    cur_r = int(plan_obj.get("current_rating") or 1400)
    target_r = int((plan_obj.get("target_tier") or {}).get("target_rating") or cur_r + 200)
    center = int(old_task.get("rating") or cur_r)
    center = int(max(800, min(3300, round(center / 100.0) * 100)))

    replacement: Optional[Dict[str, Any]] = None
    for slack in (100, 200):
        if replacement is not None:
            break
        cur_lo = max(max(800, cur_r - 250), center - slack)
        cur_hi = min(min(3400, target_r + 250), center + slack)
        payload = {
            "rating": center,
            "min_offset": cur_lo - center,
            "max_offset": cur_hi - center,
            "count": 12,
            "difficulty_mode": "moderate",
            "tags": q_tags,
            "min_contest_id": 1200,
            "exclude_ids": list(used_ids)[:300],
        }
        raw_items = fetch_problems_fn(payload) or []
        for it in raw_items:
            pid = str(it.get("id") or "").strip()
            pr = int(it.get("rating") or 0)
            if not pid or pid in used_ids or pid.upper() in used_ids:
                continue
            if pr < cur_lo or pr > cur_hi:
                continue
            item_tags = [str(x).strip() for x in (it.get("tag") or []) if x]
            if req_norm and not ({x.lower() for x in item_tags} & req_norm):
                continue
            replacement = {
                "id": pid,
                "title": it.get("title") or pid,
                "url": it.get("url") or "",
                "rating": pr,
                "tag": item_tags[:5],
                "reason": it.get("reason") or "",
                "solved": False,
            }
            break

    if replacement is None:
        return plan_obj, None

    tasks[old_idx] = replacement
    target_day["tasks"] = tasks
    sync_plan_progress(plan_obj, set())
    return plan_obj, replacement


def sync_plan_progress(plan_obj: Dict[str, Any], solved_ids: Set[str]) -> Dict[str, Any]:
    """按用户最新 CF 已 AC 集合自动勾选计划内题目，并汇总完成进度。"""
    solved_norm = {str(x).strip().upper() for x in (solved_ids or set()) if x}
    total_tasks = 0
    done_tasks = 0
    days = plan_obj.get("days") or []
    for day in days:
        d_total = 0
        d_done = 0
        for task in day.get("tasks") or []:
            pid = str(task.get("id") or "").strip().upper()
            is_ac = pid in solved_norm or bool(task.get("solved"))
            task["solved"] = is_ac
            d_total += 1
            total_tasks += 1
            if is_ac:
                d_done += 1
                done_tasks += 1
        day["completed_count"] = d_done
        day["total_count"] = d_total
        day["completed"] = d_total > 0 and d_done >= d_total

    plan_obj["total_tasks"] = total_tasks
    plan_obj["completed_tasks"] = done_tasks
    plan_obj["completion_pct"] = int(round((done_tasks * 100.0) / total_tasks)) if total_tasks > 0 else 0
    return plan_obj


def ensure_planner_schema(cur) -> None:
    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS training_plans (
            id TEXT PRIMARY KEY,
            account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
            cf_handle TEXT NOT NULL DEFAULT '',
            current_rating INT NOT NULL DEFAULT 1200,
            target_tier_key TEXT NOT NULL DEFAULT 'expert',
            target_rating INT NOT NULL DEFAULT 1600,
            duration_days INT NOT NULL DEFAULT 7,
            focus_tags_json TEXT NOT NULL DEFAULT '[]',
            plan_json TEXT NOT NULL DEFAULT '{}',
            status TEXT NOT NULL DEFAULT 'active',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE INDEX IF NOT EXISTS idx_training_plans_account_updated
            ON training_plans (account_id, updated_at DESC);
        """
    )
