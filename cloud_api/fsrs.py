"""FSRS-4.5 间隔重复复习与变式检验算法模块（零外部依赖，纯 Python 实现）。"""

import json
import math
import time
from typing import Any, Dict, List, Optional, Tuple

# FSRS-4.5 开源默认权重向量（w0..w18）
FSRS_W = (
    0.40255, 1.18385, 3.173, 15.69105,
    7.1949, 0.5345, 1.4604, 0.0046,
    1.54575, 0.1192, 1.01925, 1.9395,
    0.11, 0.29605, 2.2698, 0.2315,
    2.9898, 0.51655, 0.6621,
)

# FSRS-4.5 遗忘曲线常数：R(t, S) = (1 + FACTOR * t / S)^DECAY，满足 R(S, S) = 0.9
FSRS_DECAY = -0.5
FSRS_FACTOR = 19.0 / 81.0

STUCK_TAG_CATALOG = [
    "状态设计",
    "数据结构维护",
    "边界写挂",
    "读错题",
    "超时卡常",
    "数学推导",
    "贪心结论",
    "图论建模",
]

MASTERY_GRADES = ("todo", "editorial_ac", "hint_ac", "independent_ac")


def clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, val))


def fsrs_retrievability(elapsed_days: float, stability: float) -> float:
    """计算距上次复习 elapsed_days 天后的记忆保持概率 R ∈ [0, 1]。"""
    if stability <= 0.0:
        return 0.0
    t = max(0.0, float(elapsed_days))
    return clamp((1.0 + FSRS_FACTOR * t / stability) ** FSRS_DECAY, 0.0, 1.0)


def fsrs_next_interval(stability: float, desired_retention: float = 0.9) -> int:
    """反解 R(I, S) = desired_retention 得到最优复习间隔（天）。"""
    if stability <= 0.0:
        return 1
    r = clamp(desired_retention, 0.7, 0.97)
    raw = (stability / FSRS_FACTOR) * ((r ** (1.0 / FSRS_DECAY)) - 1.0)
    return int(clamp(round(raw), 1, 365))


def fsrs_init_difficulty(rating: int) -> float:
    g = int(clamp(rating, 1, 4))
    d = FSRS_W[4] - math.exp(FSRS_W[5] * (g - 1)) + 1.0
    return clamp(d, 1.0, 10.0)


def fsrs_init_stability(rating: int) -> float:
    g = int(clamp(rating, 1, 4))
    return max(0.4, float(FSRS_W[g - 1]))


def fsrs_next_difficulty(d: float, rating: int) -> float:
    g = int(clamp(rating, 1, 4))
    d0_easy = fsrs_init_difficulty(4)
    next_d = d - FSRS_W[6] * (g - 3)
    # 均值回归防难度漂移
    reverted = FSRS_W[7] * d0_easy + (1.0 - FSRS_W[7]) * next_d
    return clamp(reverted, 1.0, 10.0)


def fsrs_stability_recall(d: float, s: float, r: float, rating: int) -> float:
    hard_penalty = FSRS_W[15] if rating == 2 else 1.0
    easy_bonus = FSRS_W[16] if rating == 4 else 1.0
    inc = (
        math.exp(FSRS_W[8])
        * (11.0 - d)
        * (max(0.1, s) ** (-FSRS_W[9]))
        * (math.exp(FSRS_W[10] * (1.0 - r)) - 1.0)
        * hard_penalty
        * easy_bonus
    )
    return max(0.5, s * (1.0 + inc))


def fsrs_stability_forget(d: float, s: float, r: float) -> float:
    new_s = (
        FSRS_W[11]
        * (d ** (-FSRS_W[12]))
        * (((max(0.1, s) + 1.0) ** FSRS_W[13]) - 1.0)
        * math.exp(FSRS_W[14] * (1.0 - r))
    )
    return clamp(new_s, 0.4, max(0.4, s))


def fsrs_review_step(
    stability: float,
    difficulty: float,
    reps: int,
    lapses: int,
    state: str,
    last_review_ts: Optional[float],
    rating: int,
    now_ts: Optional[float] = None,
    desired_retention: float = 0.9,
) -> Dict[str, Any]:
    """
    执行单次 FSRS-4.5 复习更新：
      rating: 1=Again(不会/看题解), 2=Hard(看提示AC), 3=Good(独立AC), 4=Easy(秒杀1A)
    """
    now = float(now_ts if now_ts is not None else time.time())
    g = int(clamp(rating, 1, 4))
    prev_reps = max(0, int(reps or 0))
    prev_lapses = max(0, int(lapses or 0))
    prev_s = float(stability or 0.0)
    prev_d = float(difficulty or 5.0)

    if prev_reps == 0 or prev_s <= 0.0 or (state or "new") == "new":
        new_s = fsrs_init_stability(g)
        new_d = fsrs_init_difficulty(g)
        new_reps = 1
        new_lapses = prev_lapses + (1 if g == 1 else 0)
        new_state = "learning" if g == 1 else "review"
        # 初次建卡直观间隔：Again=1d, Hard=2d, Good=4d, Easy=10d
        init_ivl = {1: 1, 2: 2, 3: 4, 4: 10}[g]
        ivl_days = max(1, min(init_ivl, fsrs_next_interval(new_s, desired_retention) + 1))
        if g == 1:
            ivl_days = 1
        elif g == 2:
            ivl_days = 2
        elif g == 3:
            ivl_days = max(3, fsrs_next_interval(new_s, desired_retention))
        else:
            ivl_days = max(8, fsrs_next_interval(new_s, desired_retention))
    else:
        elapsed_days = max(0.0, (now - float(last_review_ts or now)) / 86400.0)
        r = fsrs_retrievability(elapsed_days, prev_s)
        new_d = fsrs_next_difficulty(prev_d, g)
        new_reps = prev_reps + 1
        if g == 1:
            new_s = fsrs_stability_forget(new_d, prev_s, r)
            new_lapses = prev_lapses + 1
            new_state = "relearning"
            ivl_days = 1
        else:
            new_s = fsrs_stability_recall(new_d, prev_s, r, g)
            new_lapses = prev_lapses
            new_state = "review"
            ivl_days = fsrs_next_interval(new_s, desired_retention)
            if g == 2:
                ivl_days = max(1, int(round(ivl_days * 0.8)))
            elif g == 4:
                ivl_days = max(ivl_days + 2, int(round(ivl_days * 1.25)))
            ivl_days = int(clamp(ivl_days, 1, 365))

    due_ts = now + ivl_days * 86400.0
    return {
        "stability": round(new_s, 3),
        "difficulty": round(new_d, 3),
        "reps": new_reps,
        "lapses": new_lapses,
        "state": new_state,
        "interval_days": ivl_days,
        "last_review_ts": int(now),
        "due_ts": int(due_ts),
        "retrievability": 1.0,
    }


def preview_fsrs_intervals(
    stability: float,
    difficulty: float,
    reps: int,
    lapses: int,
    state: str,
    last_review_ts: Optional[float],
    now_ts: Optional[float] = None,
) -> Dict[str, int]:
    """预计算 4 档评分对应的下次复习间隔天数，便于前端按钮直接展示。"""
    out: Dict[str, int] = {}
    for g in (1, 2, 3, 4):
        res = fsrs_review_step(stability, difficulty, reps, lapses, state, last_review_ts, g, now_ts=now_ts)
        out[str(g)] = int(res["interval_days"])
    return out


def compute_card_fsrs_view(row_dict: Dict[str, Any], now_ts: Optional[float] = None) -> Dict[str, Any]:
    """为单条 bookmark 补齐实时记忆保持率 R、是否到期与 4 档预测间隔。"""
    now = float(now_ts if now_ts is not None else time.time())
    s = float(row_dict.get("fsrs_stability") or 0.0)
    d = float(row_dict.get("fsrs_difficulty") or 5.0)
    reps = int(row_dict.get("fsrs_reps") or 0)
    lapses = int(row_dict.get("fsrs_lapses") or 0)
    st = str(row_dict.get("fsrs_state") or "new")
    last_rev_sec = row_dict.get("last_review_sec")
    due_sec = row_dict.get("due_sec")

    if reps > 0 and s > 0.0 and last_rev_sec:
        elapsed_days = max(0.0, (now - float(last_rev_sec)) / 86400.0)
        retr = round(fsrs_retrievability(elapsed_days, s), 3)
    else:
        retr = 0.0

    is_due = bool(due_sec is not None and float(due_sec) <= now)
    days_until_due = None if due_sec is None else round((float(due_sec) - now) / 86400.0, 2)

    return {
        "mastery_grade": row_dict.get("mastery_grade") or "todo",
        "stuck_tags": row_dict.get("stuck_tags") or [],
        "stability": round(s, 2),
        "difficulty": round(d, 2),
        "reps": reps,
        "lapses": lapses,
        "state": st,
        "retrievability": retr,
        "retrievability_pct": int(round(retr * 100)) if reps > 0 else None,
        "last_review_at": int(last_rev_sec * 1000) if last_rev_sec else None,
        "due_at": int(due_sec * 1000) if due_sec else None,
        "is_due": is_due,
        "days_until_due": days_until_due,
        "last_variant_id": row_dict.get("last_variant_id") or "",
        "review_history": row_dict.get("review_history") or [],
        "next_intervals": preview_fsrs_intervals(s, d, reps, lapses, st, last_rev_sec, now_ts=now),
    }


def init_fsrs_from_mastery(
    mastery_grade: str,
    prev_reps: int,
    prev_s: float,
    prev_d: float,
    prev_lapses: int,
    prev_state: str,
    last_review_sec: Optional[float],
    now_ts: Optional[float] = None,
) -> Optional[Dict[str, Any]]:
    """当用户首次把收藏题标为 editorial_ac / hint_ac / independent_ac 时自动初始化 FSRS 计划。"""
    grade_map = {
        "editorial_ac": 1,     # 看题解过 -> 1 天后首轮变式检验
        "hint_ac": 2,          # 看提示过 -> 2 天后首轮变式检验
        "independent_ac": 3,   # 独立 AC -> 4 天后巩固检验
    }
    if mastery_grade not in grade_map:
        return None
    if prev_reps > 0 and prev_s > 0.0:
        return None
    return fsrs_review_step(
        prev_s, prev_d, 0, prev_lapses, "new", last_review_sec, grade_map[mastery_grade], now_ts=now_ts
    )


def ensure_fsrs_schema(cur) -> None:
    """幂等为 bookmarks 表补齐 FSRS 记忆状态与卡点标签列（向下兼容旧表）。"""
    cur.execute(
        """
        ALTER TABLE bookmarks ADD COLUMN IF NOT EXISTS mastery_grade TEXT NOT NULL DEFAULT 'todo';
        ALTER TABLE bookmarks ADD COLUMN IF NOT EXISTS stuck_tags_json TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE bookmarks ADD COLUMN IF NOT EXISTS fsrs_stability REAL NOT NULL DEFAULT 0;
        ALTER TABLE bookmarks ADD COLUMN IF NOT EXISTS fsrs_difficulty REAL NOT NULL DEFAULT 5.0;
        ALTER TABLE bookmarks ADD COLUMN IF NOT EXISTS fsrs_reps INT NOT NULL DEFAULT 0;
        ALTER TABLE bookmarks ADD COLUMN IF NOT EXISTS fsrs_lapses INT NOT NULL DEFAULT 0;
        ALTER TABLE bookmarks ADD COLUMN IF NOT EXISTS fsrs_state TEXT NOT NULL DEFAULT 'new';
        ALTER TABLE bookmarks ADD COLUMN IF NOT EXISTS last_review_at TIMESTAMPTZ;
        ALTER TABLE bookmarks ADD COLUMN IF NOT EXISTS due_at TIMESTAMPTZ;
        ALTER TABLE bookmarks ADD COLUMN IF NOT EXISTS last_variant_id TEXT NOT NULL DEFAULT '';
        ALTER TABLE bookmarks ADD COLUMN IF NOT EXISTS review_history_json TEXT NOT NULL DEFAULT '[]';

        CREATE INDEX IF NOT EXISTS idx_bookmarks_account_due
            ON bookmarks (account_id, due_at);
        """
    )


def parse_json_list(raw: Optional[str]) -> List[Any]:
    try:
        val = json.loads(raw or "[]")
        return val if isinstance(val, list) else []
    except Exception:
        return []
