"""冲分路径规划器（Rating Gain Planner）：基于 tier_benchmarks 与动态 6 维 IRT 生成 7/14 天结构化训练计划。"""

import json
import math
from typing import Any, Callable, Dict, List, Optional, Set, Tuple

TARGET_TIERS: List[Dict[str, Any]] = [
    {"key": "pupil", "name": "绿名 (Pupil)", "min_rating": 1200, "target_rating": 1250},
    {"key": "specialist", "name": "青名 (Specialist)", "min_rating": 1400, "target_rating": 1450},
    {"key": "expert", "name": "蓝名 (Expert)", "min_rating": 1600, "target_rating": 1650},
    {"key": "cm", "name": "紫名 (Candidate Master)", "min_rating": 1900, "target_rating": 1920},
    {"key": "master", "name": "黄名 (Master)", "min_rating": 2100, "target_rating": 2120},
    {"key": "im", "name": "橙名 (Intl Master)", "min_rating": 2300, "target_rating": 2320},
    {"key": "gm", "name": "红名 (Grandmaster)", "min_rating": 2400, "target_rating": 2450},
]

# CF 竞赛高频核心专题及其 ROI 权重（依据 Div.1/Div.2 近年出题频率）
PLANNER_AXES: List[Dict[str, Any]] = [
    {"tag": "dp", "zh": "动态规划", "bench_key": "dp", "freq_weight": 1.30, "prereqs": ["greedy", "math"]},
    {"tag": "greedy", "zh": "贪心与构造", "bench_key": "__axis_greedy__", "freq_weight": 1.25, "prereqs": ["sortings", "implementation"]},
    {"tag": "graphs", "zh": "图论与树", "bench_key": "__axis_graphs__", "freq_weight": 1.20, "prereqs": ["dfs and similar", "trees"]},
    {"tag": "data structures", "zh": "数据结构", "bench_key": "data structures", "freq_weight": 1.18, "prereqs": ["binary search", "sortings"]},
    {"tag": "math", "zh": "数学与数论", "bench_key": "math", "freq_weight": 1.15, "prereqs": ["number theory", "combinatorics"]},
    {"tag": "binary search", "zh": "二分与双指针", "bench_key": "binary search", "freq_weight": 1.10, "prereqs": ["two pointers", "sortings"]},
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
) -> Dict[str, Any]:
    """
    结合目标段位真实基准（tier_benchmarks）与选手动态 6 维 IRT 能力值，
    按「距目标段位中位差距 × 竞赛出题频率 × 卡壳/动量因子」计算每个专题的冲分 ROI。
    """
    tag_map: Dict[str, Dict[str, Any]] = {}
    for item in profile_tags or []:
        if isinstance(item, dict) and item.get("tag"):
            tag_map[str(item["tag"])] = item

    target_r = int(target_tier["target_rating"])
    bench = tier_bench_map or {}
    axis_reports: List[Dict[str, Any]] = []

    for ax in PLANNER_AXES:
        t = ax["tag"]
        info = tag_map.get(t, {})
        theta = int(info.get("theta") or max(800, current_rating - 100))
        momentum = int(info.get("momentum") or 0)
        solved = int(info.get("solved") or 0)
        struggled = bool(info.get("struggled") or False)

        # 优先使用目标段位真实采样基准 p50；样本不足时平滑回退到 target_rating
        b_entry = bench.get(ax["bench_key"]) or bench.get(t) or {}
        b_samples = int(b_entry.get("sample_count") or 0)
        target_p50 = int(round(float(b_entry["p50"]))) if b_samples >= 3 and b_entry.get("p50") else target_r

        gap = max(0, target_p50 - theta)
        struggle_boost = 1.25 if struggled else 1.0
        # 近期动量为负说明手生，适度提高补强 ROI
        rust_boost = 1.12 if momentum <= -35 else 1.0
        # 题量极少的薄弱核心模块给予冷启动补强倾斜
        volume_boost = 1.15 if solved < 8 else 1.0
        roi_score = round((gap + 60.0) * ax["freq_weight"] * struggle_boost * rust_boost * volume_boost, 1)

        axis_reports.append(
            {
                "tag": t,
                "zh": ax["zh"],
                "theta": theta,
                "momentum": momentum,
                "target_p50": target_p50,
                "gap": gap,
                "solved": solved,
                "struggled": struggled,
                "roi_score": roi_score,
                "prereqs": list(ax["prereqs"]),
                "bench_samples": b_samples,
            }
        )

    axis_reports.sort(key=lambda x: (-x["roi_score"], -x["gap"]))
    focus = axis_reports[:2]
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
    生成 7 天或 14 天结构化冲分计划：
      - Phase 1（前 2 天）：前置基础巩固与热身建信心
      - Phase 2（中间爬坡期）：针对 Top-2 高 ROI 短板逐日梯度加难
      - Phase 3（最后 1~2 天）：综合限时小测验收 + FSRS 到期变式复盘
    """
    days_total = 14 if int(duration_days or 7) >= 14 else 7
    focus_details = analysis["focus_details"]
    focus_tags = analysis["focus_tags"] or ["dp", "greedy"]
    prereq_tags = analysis["prereq_tags"] or ["binary search", "sortings"]
    target_r = int(analysis["target_tier"]["target_rating"])
    cur_r = max(800, int(current_rating or 1200))

    used_ids: Set[str] = set(already_excluded or set())
    day_schedule: List[Dict[str, Any]] = []

    def _pull_batch(tags: List[str], rating_center: int, diff_mode: str, count: int) -> List[Dict[str, Any]]:
        payload = {
            "rating": int(max(800, min(3300, rating_center))),
            "count": max(count + 2, 4),
            "difficulty_mode": diff_mode,
            "tags": tags,
            "min_contest_id": 1200,
            "exclude_ids": list(used_ids)[:250],
        }
        raw_items = fetch_problems_fn(payload) or []
        picked: List[Dict[str, Any]] = []
        for it in raw_items:
            pid = str(it.get("id") or "").strip()
            if not pid or pid in used_ids:
                continue
            used_ids.add(pid)
            picked.append(
                {
                    "id": pid,
                    "title": it.get("title") or pid,
                    "url": it.get("url") or "",
                    "rating": int(it.get("rating") or 0),
                    "tag": list(it.get("tag") or [])[:5],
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
            phase_label = "前置筑基"
            target_focus = f0 if d == 1 else f1
            day_tags = [target_focus["tag"]] + prereq_tags[:1]
            r_center = min(cur_r, int(target_focus.get("theta") or cur_r) + 50)
            tasks = _pull_batch(day_tags, r_center, "easy", 2)
            goal = f"巩固 {target_focus['zh']} 及前置基础，找回 1A 手感"
        elif d < p3_start:
            phase = "climb"
            phase_label = "短板爬坡"
            progress = (d - p1_end) / float(ramp_days + 1)
            target_focus = f0 if ((d - p1_end) % 2 == 1) else f1
            start_r = max(800, min(cur_r, int(target_focus.get("theta") or cur_r) + 40))
            end_r = max(start_r + 100, target_r)
            r_center = int(round(start_r + progress * (end_r - start_r)))
            diff_mode = "moderate" if progress < 0.72 else "hard"
            tasks = _pull_batch([target_focus["tag"]], r_center, diff_mode, 2)
            goal = f"{target_focus['zh']} 专项上分（目标难度 ~{r_center}）"
        else:
            phase = "checkpoint"
            phase_label = "限时验收"
            r_center = int(round(0.35 * cur_r + 0.65 * target_r))
            tasks = _pull_batch(focus_tags[:2], r_center, "moderate", 3 if d == days_total else 2)
            goal = "综合 90 分钟限时自测 + 复盘本周错题变式"

        # 若带标签召回不足 2 题，退化到无 tag 限制补足
        if len(tasks) < 2:
            extra = _pull_batch([], cur_r + 100, "moderate", 2 - len(tasks))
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
