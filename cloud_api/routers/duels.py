"""1v1 好友竞速对战、SSE 实时推送与 Duel ELO 结算引擎。"""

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

# ==================== 1v1 好友竞速对战 & Duel ELO 体系 ====================
DUEL_PROBLEMSET_CACHE_KEY = "cf:problemset:slim:v1"
DUEL_PROBLEMSET_TTL_SEC = 6 * 3600
DUEL_DEFAULT_ELO = 1400


class DuelCreateReq(BaseModel):
    opponent_handle: str = Field(default="", max_length=64)
    problem_count: int = Field(default=4, ge=2, le=6)
    duration_min: int = Field(default=45, ge=15, le=180)
    rating_mode: str = Field(default="auto", max_length=16)
    rating_min: int = Field(default=1400, ge=800, le=3500)
    rating_max: int = Field(default=2000, ge=800, le=3500)
    tag_filter: str = Field(default="", max_length=48)
    min_contest_id: int = Field(default=1200, ge=0, le=3000)


class DuelRefreshReq(BaseModel):
    side: str = Field(default="both", max_length=16)
    from_client_probe: bool = Field(default=False)


class DuelNotifySubmitReq(BaseModel):
    duel_code: str = Field(default="", max_length=16)
    problem_id: str = Field(default="", max_length=24)
    submission_id: int = Field(default=0, ge=0)
    verdict: str = Field(default="", max_length=48)


def _duel_tier(elo: int) -> Dict[str, str]:
    """段位颜色严格对齐 Codeforces 灰/绿/青/蓝/紫/黄/橙/红/黑红 9 档体系。"""
    e = int(elo or DUEL_DEFAULT_ELO)
    if e >= 3000:
        return {"key": "lgm", "name": "黑红 LGM", "short": "LGM", "color": "#fb7185"}
    if e >= 2400:
        return {"key": "gm", "name": "红名 GM", "short": "GM", "color": "#f87171"}
    if e >= 2300:
        return {"key": "im", "name": "橙名 IM", "short": "IM", "color": "#fb923c"}
    if e >= 2100:
        return {"key": "master", "name": "黄名 Master", "short": "MS", "color": "#fbbf24"}
    if e >= 1900:
        return {"key": "cm", "name": "紫名 CM", "short": "CM", "color": "#c084fc"}
    if e >= 1600:
        return {"key": "expert", "name": "蓝名 Expert", "short": "EX", "color": "#60a5fa"}
    if e >= 1400:
        return {"key": "specialist", "name": "青名 Specialist", "short": "SP", "color": "#2dd4bf"}
    if e >= 1200:
        return {"key": "pupil", "name": "绿名 Pupil", "short": "PP", "color": "#4ade80"}
    return {"key": "newbie", "name": "灰名 Newbie", "short": "NB", "color": "#9ca3af"}


def _gen_duel_code(cur) -> str:
    for _ in range(16):
        code = "".join(secrets.choice(ROOM_CODE_ALPHABET) for _ in range(6))
        cur.execute("SELECT 1 FROM duels WHERE code = %s", (code,))
        if not cur.fetchone():
            return code
    return "".join(secrets.choice(ROOM_CODE_ALPHABET) for _ in range(8))


def _norm_base_title(title: str) -> str:
    s = re.sub(r"\s+", " ", str(title or "").strip().lower())
    if s.endswith(")"):
        idx = s.rfind("(")
        if idx > 0:
            inside = s[idx + 1 : -1]
            if (
                "version" in inside
                or inside in ("easy", "medium", "hard", "extreme", "simplified")
                or "div." in inside
                or "part " in inside
            ):
                s = re.sub(r"[\s:-]+$", "", s[:idx])
    return s


def _get_cached_cf_problemset() -> List[Dict[str, Any]]:
    try:
        cached = redis_client.get(DUEL_PROBLEMSET_CACHE_KEY)
        if cached:
            parsed = json.loads(cached)
            if isinstance(parsed, list) and len(parsed) > 500:
                return parsed
    except Exception:
        pass

    data = _fetch_cf_json_gzip("problemset.problems", {}, timeout=22)
    slim: List[Dict[str, Any]] = []
    if data and isinstance(data.get("result"), dict):
        probs = data["result"].get("problems") or []
        stats = data["result"].get("problemStatistics") or []
        solved_map: Dict[str, int] = {}
        for st in stats:
            if isinstance(st, dict) and st.get("contestId") and st.get("index"):
                solved_map[f"{st['contestId']}{st['index']}"] = int(st.get("solvedCount") or 0)
        for p in probs:
            if not isinstance(p, dict):
                continue
            cid = p.get("contestId")
            idx = str(p.get("index") or "").strip()
            rating = int(p.get("rating") or 0)
            tags = [str(t) for t in (p.get("tags") or []) if isinstance(t, str)]
            if not isinstance(cid, int) or cid <= 0 or cid >= 100000 or not idx:
                continue
            if rating < 800 or rating > 3500:
                continue
            if "*special" in tags:
                continue
            pid = f"{cid}{idx}"
            slim.append(
                {
                    "id": pid,
                    "c": cid,
                    "i": idx,
                    "n": str(p.get("name") or pid),
                    "r": rating,
                    "t": tags[:10],
                    "s": solved_map.get(pid, 0),
                }
            )
    if slim:
        try:
            redis_client.setex(DUEL_PROBLEMSET_CACHE_KEY, DUEL_PROBLEMSET_TTL_SEC, json.dumps(slim, ensure_ascii=False))
        except Exception:
            pass
        return slim

    # 本地兜底缓存（若 CF problemset 接口短暂波动）
    for path in (
        "/opt/cf-recommender/current/cf_problems_cache.json",
        "/opt/cf-recommender/cf_problems_cache.json",
    ):
        if os.path.exists(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                items = raw if isinstance(raw, list) else (raw.get("problems") or [])
                for p in items:
                    cid = p.get("contestId") or p.get("contest_id")
                    idx = str(p.get("index") or "").strip()
                    rating = int(p.get("rating") or 0)
                    if isinstance(cid, int) and 0 < cid < 100000 and idx and 800 <= rating <= 3500:
                        slim.append(
                            {
                                "id": f"{cid}{idx}",
                                "c": cid,
                                "i": idx,
                                "n": str(p.get("name") or f"{cid}{idx}"),
                                "r": rating,
                                "t": list(p.get("tags") or [])[:10],
                                "s": int(p.get("solvedCount") or p.get("solved") or 0),
                            }
                        )
                if slim:
                    return slim
            except Exception:
                pass
    return []


def _fetch_player_excluded_sets(handle: str) -> Tuple[set, set]:
    ids = set()
    titles = set()
    if not handle:
        return ids, titles
    st = _fetch_cf_json_gzip("user.status", {"handle": handle, "from": 1, "count": 5000}, timeout=16)
    subs = st.get("result") if (st and isinstance(st.get("result"), list)) else []
    for sub in subs:
        if not isinstance(sub, dict):
            continue
        prob = sub.get("problem") or {}
        cid = prob.get("contestId")
        idx = str(prob.get("index") or "").strip()
        if isinstance(cid, int) and cid > 0 and idx:
            ids.add(f"{cid}{idx}")
        if prob.get("name"):
            titles.add(_norm_base_title(str(prob["name"])))
    return ids, titles


def _compute_auto_rating_range(r_a: int, r_b: int, count: int) -> Tuple[int, int]:
    vals = [r for r in (int(r_a or 0), int(r_b or 0)) if r > 0]
    avg = (sum(vals) / len(vals)) if vals else 1400.0
    center = max(900, min(3000, int(round(avg / 100.0) * 100)))
    half = 200 if count <= 3 else (300 if count <= 5 else 400)
    rmin = max(800, center - half)
    rmax = min(3400, center + half)
    return rmin, rmax


def _pick_duel_problems(
    handle_a: str,
    handle_b: str,
    problem_count: int,
    rating_min: int,
    rating_max: int,
    tag_filter: str = "",
    min_contest_id: int = 1200,
) -> List[Dict[str, Any]]:
    problemset = _get_cached_cf_problemset()
    if not problemset:
        raise HTTPException(status_code=503, detail="暂时无法加载 Codeforces 题库，请稍后重试")

    with ThreadPoolExecutor(max_workers=2) as pool:
        fa = pool.submit(_fetch_player_excluded_sets, handle_a)
        fb = pool.submit(_fetch_player_excluded_sets, handle_b)
        ids_a, titles_a = fa.result()
        ids_b, titles_b = fb.result()

    excluded_ids = ids_a | ids_b
    excluded_titles = titles_a | titles_b
    tag_clean = tag_filter.strip().lower()
    rmin = max(800, min(3500, int(rating_min)))
    rmax = max(rmin, min(3500, int(rating_max)))
    n = max(2, min(6, int(problem_count)))

    # 梯度目标难度序列（取整百）
    targets: List[int] = []
    for k in range(n):
        frac = (k / (n - 1)) if n > 1 else 0.5
        t_val = int(round((rmin + (rmax - rmin) * frac) / 100.0) * 100)
        targets.append(max(800, min(3500, t_val)))

    chosen: List[Dict[str, Any]] = []
    used_ids = set(excluded_ids)
    used_titles = set(excluded_titles)
    used_contests = set()

    for target_r in targets:
        picked = None
        for tol, min_cid in ((0, min_contest_id), (100, min_contest_id), (200, min_contest_id), (300, 0), (500, 0)):
            cands = []
            for p in problemset:
                if p["id"] in used_ids or p["c"] in used_contests:
                    continue
                if p["c"] < min_cid:
                    continue
                if abs(p["r"] - target_r) > tol:
                    continue
                if tag_clean and tag_clean not in [t.lower() for t in p["t"]]:
                    continue
                if tag_clean != "interactive" and "interactive" in [t.lower() for t in p["t"]]:
                    continue
                nt = _norm_base_title(p["n"])
                if nt in used_titles:
                    continue
                cands.append(p)
            if cands:
                # 偏爱做过人数较健康、题面质量好的题
                cands.sort(key=lambda x: x["s"], reverse=True)
                pool_top = cands[: min(len(cands), 45)]
                picked = random.choice(pool_top)
                break
        if picked:
            used_ids.add(picked["id"])
            used_titles.add(_norm_base_title(picked["n"]))
            used_contests.add(picked["c"])
            chosen.append(picked)

    if len(chosen) < 2:
        raise HTTPException(
            status_code=400,
            detail="当前难度/专题条件下找不到足够多双方都未做过的题，请放宽难度区间或取消专题筛选",
        )

    chosen.sort(key=lambda x: (x["r"], x["c"]))
    letters = "ABCDEFGH"
    out: List[Dict[str, Any]] = []
    for idx, p in enumerate(chosen):
        out.append(
            {
                "letter": letters[idx],
                "id": p["id"],
                "contest_id": p["c"],
                "index": p["i"],
                "title": p["n"],
                "rating": p["r"],
                "tags": p["t"],
                "solved": p["s"],
                "url": f"https://codeforces.com/problemset/problem/{p['c']}/{p['i']}",
            }
        )
    return out


def _ensure_duel_rating_row(cur, handle: str, avatar: str = "", cf_rating: int = 0) -> Dict[str, Any]:
    hl = handle.lower()
    cur.execute(
        """
        INSERT INTO duel_ratings (handle_lower, handle, avatar, cf_rating)
        VALUES (%s, %s, %s, %s)
        ON CONFLICT (handle_lower) DO UPDATE SET
            handle = EXCLUDED.handle,
            avatar = CASE WHEN EXCLUDED.avatar <> '' THEN EXCLUDED.avatar ELSE duel_ratings.avatar END,
            cf_rating = CASE WHEN EXCLUDED.cf_rating > 0 THEN EXCLUDED.cf_rating ELSE duel_ratings.cf_rating END
        RETURNING handle, avatar, cf_rating, elo, peak_elo, wins, losses, draws, streak, best_streak, total_solved
        """,
        (hl, handle, avatar or "", int(cf_rating or 0)),
    )
    r = cur.fetchone()
    elo = int(r[3])
    return {
        "handle": r[0],
        "avatar": r[1] or "",
        "cf_rating": int(r[2] or 0),
        "elo": elo,
        "peak_elo": int(r[4] or elo),
        "wins": int(r[5] or 0),
        "losses": int(r[6] or 0),
        "draws": int(r[7] or 0),
        "streak": int(r[8] or 0),
        "best_streak": int(r[9] or 0),
        "total_solved": int(r[10] or 0),
        "tier": _duel_tier(elo),
    }


def _settle_duel_elo_locked(
    cur,
    duel_id: str,
    creator_handle: str,
    creator_avatar: str,
    creator_cf_rating: int,
    opponent_handle: str,
    opponent_avatar: str,
    opponent_cf_rating: int,
    winner_side: str,
    finish_reason: str,
    c_solved: int,
    o_solved: int,
    problem_count: int = 4,
    rating_max: int = 2000,
    problems: Optional[List[Dict[str, Any]]] = None,
    standings: Optional[Dict[str, Any]] = None,
) -> Dict[str, int]:
    """原子结算 CF 风格双因子 Duel Rating（对手分差 Seed + Div.2 净胜表现分 + 题单防刷分权重 + 前 5 场定级加速）。"""
    c_row = _ensure_duel_rating_row(cur, creator_handle, creator_avatar, creator_cf_rating)
    o_row = _ensure_duel_rating_row(cur, opponent_handle, opponent_avatar, opponent_cf_rating)

    c_before = c_row["elo"]
    o_before = o_row["elo"]

    # 双方均 0 题且超时/流局，不扣不加 Rating（防止挂机空房刷分）
    if c_solved == 0 and o_solved == 0 and finish_reason in ("time_up", "no_contest"):
        cur.execute(
            """
            UPDATE duels
            SET status = 'finished',
                winner_side = 'draw',
                finish_reason = 'no_contest',
                creator_elo_before = %s,
                creator_elo_after = %s,
                opponent_elo_before = %s,
                opponent_elo_after = %s,
                creator_perf = 0,
                opponent_perf = 0,
                elo_settled = TRUE,
                ended_at = COALESCE(ended_at, NOW())
            WHERE id = %s AND elo_settled = FALSE
            """,
            (c_before, c_before, o_before, o_before, duel_id),
        )
        return {
            "creator_elo_before": c_before,
            "creator_elo_after": c_before,
            "opponent_elo_before": o_before,
            "opponent_elo_after": o_before,
            "creator_perf": 0,
            "opponent_perf": 0,
        }

    # 1. CF 风格定级加速步长：前 5 场 K=80（快速定级），6-15 场 K=48，稳定期 K=32
    c_games = c_row["wins"] + c_row["losses"] + c_row["draws"]
    o_games = o_row["wins"] + o_row["losses"] + o_row["draws"]
    k_c = 80 if c_games < 5 else (48 if c_games < 15 else 32)
    k_o = 80 if o_games < 5 else (48 if o_games < 15 else 32)

    # 2. 因子一：双方当前 Duel Rating 差（CF Logistic 预期胜率）
    exp_c = 1.0 / (1.0 + (10.0 ** ((o_before - c_before) / 400.0)))
    exp_o = 1.0 - exp_c
    score_c = 1.0 if winner_side == "creator" else (0.5 if winner_side == "draw" else 0.0)
    score_o = 1.0 - score_c

    # 3. 因子二：Div.2 风格赛场表现倍率（净胜题数 + AK 碾压）
    gap = abs(int(c_solved) - int(o_solved))
    winner_solved = c_solved if winner_side == "creator" else o_solved
    if winner_side == "draw" or finish_reason in ("resign_creator", "resign_opponent"):
        margin_mult = 1.0
    elif gap == 0:
        margin_mult = 0.90  # 同题数靠罚时险胜
    elif gap == 1:
        margin_mult = 1.05
    elif gap == 2:
        margin_mult = 1.20
    else:
        margin_mult = 1.32
    if winner_side in ("creator", "opponent") and winner_solved >= max(2, int(problem_count or 4)) and gap >= 2:
        margin_mult = max(margin_mult, 1.32)

    # 4. 题单难度防刷分权重（高分号故意开超低难度水题局时衰减加分）
    diff_weight = 1.0
    if winner_side in ("creator", "opponent"):
        winner_before = c_before if winner_side == "creator" else o_before
        top_r = max(800, int(rating_max or 1600))
        deficit = winner_before - top_r
        if deficit > 200:
            diff_weight = max(0.45, 1.0 - (deficit - 200) / 1200.0)

    delta_c = int(round(k_c * (score_c - exp_c) * margin_mult * diff_weight))
    delta_o = int(round(k_o * (score_o - exp_o) * margin_mult * diff_weight))
    if winner_side == "creator":
        delta_c = max(1, delta_c)
        delta_o = min(-1, delta_o)
    elif winner_side == "opponent":
        delta_o = max(1, delta_o)
        delta_c = min(-1, delta_c)

    c_after = max(800, c_before + delta_c)
    o_after = max(800, o_before + delta_o)

    # 5. 计算本场 CF 风格表现分 Performance（综合对手 Rating + 净胜幅度 + 本场 AC 题均分）
    prob_rating_map = {str(p.get("id")): int(p.get("rating") or 0) for p in (problems or []) if isinstance(p, dict)}

    def _avg_solved_rating(side_key: str) -> int:
        if not standings or not isinstance(standings.get(side_key), dict):
            return 0
        vals = [
            prob_rating_map[pid]
            for pid, rec in standings[side_key].items()
            if isinstance(rec, dict) and rec.get("solved") and prob_rating_map.get(pid, 0) > 0
        ]
        return int(round(sum(vals) / len(vals))) if vals else 0

    def _calc_perf(opp_elo: int, is_win: bool, is_draw: bool, avg_prob_r: int) -> int:
        if is_draw:
            base_p = float(opp_elo)
        else:
            if finish_reason in ("resign_creator", "resign_opponent"):
                shift = 260.0
            elif gap == 0:
                shift = 180.0
            else:
                shift = 220.0 + 95.0 * min(3, gap)
            base_p = float(opp_elo) + (shift if is_win else -shift)
        if avg_prob_r > 0:
            blended = 0.72 * base_p + 0.28 * (avg_prob_r + (120.0 if is_win else 0.0))
        else:
            blended = base_p
        return max(800, min(3600, int(round(blended))))

    c_perf = _calc_perf(o_before, winner_side == "creator", winner_side == "draw", _avg_solved_rating("creator"))
    o_perf = _calc_perf(c_before, winner_side == "opponent", winner_side == "draw", _avg_solved_rating("opponent"))

    # 先用 CAS 锁定 duels.elo_settled，防止并发重复结算
    cur.execute(
        """
        UPDATE duels
        SET status = 'finished',
            winner_side = %s,
            finish_reason = %s,
            creator_elo_before = %s,
            creator_elo_after = %s,
            opponent_elo_before = %s,
            opponent_elo_after = %s,
            creator_perf = %s,
            opponent_perf = %s,
            elo_settled = TRUE,
            ended_at = COALESCE(ended_at, NOW())
        WHERE id = %s AND elo_settled = FALSE
        """,
        (winner_side, finish_reason, c_before, c_after, o_before, o_after, c_perf, o_perf, duel_id),
    )
    if (cur.rowcount or 0) == 0:
        return {
            "creator_elo_before": c_before,
            "creator_elo_after": c_before,
            "opponent_elo_before": o_before,
            "opponent_elo_after": o_before,
            "creator_perf": c_perf,
            "opponent_perf": o_perf,
        }

    def _update_player(hl: str, row: Dict[str, Any], new_elo: int, outcome: str, solved_add: int):
        w = row["wins"] + (1 if outcome == "win" else 0)
        l = row["losses"] + (1 if outcome == "loss" else 0)
        d = row["draws"] + (1 if outcome == "draw" else 0)
        if outcome == "win":
            st = (row["streak"] + 1) if row["streak"] > 0 else 1
        elif outcome == "loss":
            st = (row["streak"] - 1) if row["streak"] < 0 else -1
        else:
            st = 0
        best_st = max(row["best_streak"], st)
        peak = max(row["peak_elo"], new_elo)
        cur.execute(
            """
            UPDATE duel_ratings
            SET elo = %s, peak_elo = %s, wins = %s, losses = %s, draws = %s,
                streak = %s, best_streak = %s, total_solved = total_solved + %s, updated_at = NOW()
            WHERE handle_lower = %s
            """,
            (new_elo, peak, w, l, d, st, best_st, int(solved_add), hl),
        )

    c_out = "win" if winner_side == "creator" else ("loss" if winner_side == "opponent" else "draw")
    o_out = "win" if winner_side == "opponent" else ("loss" if winner_side == "creator" else "draw")
    _update_player(creator_handle.lower(), c_row, c_after, c_out, c_solved)
    _update_player(opponent_handle.lower(), o_row, o_after, o_out, o_solved)

    return {
        "creator_elo_before": c_before,
        "creator_elo_after": c_after,
        "opponent_elo_before": o_before,
        "opponent_elo_after": o_after,
        "creator_perf": c_perf,
        "opponent_perf": o_perf,
    }


def _serialize_duel_row(row, h2h: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    try:
        problems = json.loads(row[19] or "[]")
    except Exception:
        problems = []
    try:
        standings = json.loads(row[20] or "{}")
    except Exception:
        standings = {}
    started_ms = int(row[33]) * 1000 if row[33] is not None else 0
    ended_ms = int(row[34]) * 1000 if row[34] is not None else 0
    dur_min = int(row[14] or 45)
    deadline_ms = (started_ms + dur_min * 60 * 1000) if started_ms else 0

    return {
        "id": row[0],
        "code": row[1],
        "status": row[2],
        "creator": {
            "account_id": row[3],
            "handle": row[4],
            "avatar": row[6] or "",
            "cf_rating": int(row[7] or 0),
            "solved": int(row[23] or 0),
            "penalty": int(row[24] or 0),
            "elo_before": int(row[27] or DUEL_DEFAULT_ELO),
            "elo_after": int(row[28] or DUEL_DEFAULT_ELO),
            "elo_delta": int(row[28] or DUEL_DEFAULT_ELO) - int(row[27] or DUEL_DEFAULT_ELO),
            "perf": int(row[36] or 0) if len(row) > 36 else 0,
            "tier": _duel_tier(int(row[28] or DUEL_DEFAULT_ELO)),
        },
        "opponent": {
            "account_id": row[8] or "",
            "handle": row[9] or "",
            "avatar": row[11] or "",
            "cf_rating": int(row[12] or 0),
            "solved": int(row[25] or 0),
            "penalty": int(row[26] or 0),
            "elo_before": int(row[29] or DUEL_DEFAULT_ELO),
            "elo_after": int(row[30] or DUEL_DEFAULT_ELO),
            "elo_delta": int(row[30] or DUEL_DEFAULT_ELO) - int(row[29] or DUEL_DEFAULT_ELO),
            "perf": int(row[37] or 0) if len(row) > 37 else 0,
            "tier": _duel_tier(int(row[30] or DUEL_DEFAULT_ELO)),
        },
        "is_open_invite": bool(row[13]),
        "problem_count": int(row[13 + 1] if False else row[14 - 1]),
        "duration_min": dur_min,
        "rating_min": int(row[16] or 1400),
        "rating_max": int(row[17] or 2000),
        "tag_filter": row[18] or "",
        "problems": problems,
        "standings": standings,
        "winner_side": row[21] or "",
        "finish_reason": row[22] or "",
        "elo_settled": bool(row[31]),
        "created_at": int(row[32] or 0) * 1000,
        "started_at": started_ms,
        "deadline_at": deadline_ms,
        "ended_at": ended_ms,
        "last_polled_at": int(row[35]) * 1000 if row[35] is not None else 0,
        "h2h": h2h,
    }


DUEL_SELECT_SQL = """
    SELECT id, code, status,
           creator_account_id, creator_handle, creator_handle_lower, creator_avatar, creator_cf_rating,
           opponent_account_id, opponent_handle, opponent_handle_lower, opponent_avatar, opponent_cf_rating,
           is_open_invite, duration_min, problem_count, rating_min, rating_max, tag_filter,
           problems_json, standings_json, winner_side, finish_reason,
           creator_solved, creator_penalty, opponent_solved, opponent_penalty,
           creator_elo_before, creator_elo_after, opponent_elo_before, opponent_elo_after,
           elo_settled,
           EXTRACT(EPOCH FROM created_at)::BIGINT,
           EXTRACT(EPOCH FROM started_at)::BIGINT,
           EXTRACT(EPOCH FROM ended_at)::BIGINT,
           EXTRACT(EPOCH FROM last_polled_at)::BIGINT,
           creator_perf, opponent_perf
    FROM duels
"""


def _fix_serialize_duel(row, h2h: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    out = _serialize_duel_row(row, h2h)
    # 显式修正 row[15]=problem_count, row[14]=duration_min
    out["problem_count"] = int(row[15] or 4)
    out["duration_min"] = int(row[14] or 45)
    return out


def _compute_h2h(cur, handle_a: str, handle_b: str) -> Dict[str, Any]:
    al = handle_a.strip().lower()
    bl = handle_b.strip().lower()
    if not al or not bl or al == bl:
        return {"a_wins": 0, "b_wins": 0, "draws": 0, "total": 0, "recent": []}
    cur.execute(
        """
        SELECT code, creator_handle, opponent_handle, winner_side, finish_reason,
               creator_solved, creator_penalty, opponent_solved, opponent_penalty,
               EXTRACT(EPOCH FROM ended_at)::BIGINT
        FROM duels
        WHERE status = 'finished'
          AND finish_reason <> 'no_contest'
          AND (
              (creator_handle_lower = %s AND opponent_handle_lower = %s)
              OR (creator_handle_lower = %s AND opponent_handle_lower = %s)
          )
        ORDER BY ended_at DESC NULLS LAST
        LIMIT 20
        """,
        (al, bl, bl, al),
    )
    a_wins = 0
    b_wins = 0
    draws = 0
    recent = []
    for r in cur.fetchall():
        c_is_a = (r[1] or "").lower() == al
        ws = r[3] or "draw"
        if ws == "draw":
            draws += 1
            winner_handle = ""
        elif (ws == "creator" and c_is_a) or (ws == "opponent" and not c_is_a):
            a_wins += 1
            winner_handle = handle_a
        else:
            b_wins += 1
            winner_handle = handle_b
        recent.append(
            {
                "code": r[0],
                "creator_handle": r[1],
                "opponent_handle": r[2],
                "winner_handle": winner_handle,
                "winner_side": ws,
                "creator_solved": int(r[5] or 0),
                "creator_penalty": int(r[6] or 0),
                "opponent_solved": int(r[7] or 0),
                "opponent_penalty": int(r[8] or 0),
                "ended_at": int(r[9] or 0) * 1000,
            }
        )
    return {
        "handle_a": handle_a,
        "handle_b": handle_b,
        "a_wins": a_wins,
        "b_wins": b_wins,
        "draws": draws,
        "total": a_wins + b_wins + draws,
        "recent": recent[:8],
    }


def _poll_and_update_duel(
    code: str,
    force: bool = False,
    target_side: str = "both",
    fast_signal: bool = False,
) -> Dict[str, Any]:
    clean = code.strip().upper()
    side_mode = target_side if target_side in ("creator", "opponent") else "both"
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(DUEL_SELECT_SQL + " WHERE UPPER(code) = %s", (clean,))
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="对战房间不存在")

            duel_id = row[0]
            status = row[2]
            c_handle = row[4]
            o_handle = row[9]
            started_sec = int(row[33] or 0)
            dur_min = int(row[14] or 45)
            last_polled_sec = int(row[35] or 0)
            now_sec = int(time.time())
            deadline_sec = started_sec + dur_min * 60 if started_sec else 0

            if status != "running" or not started_sec or not o_handle:
                h2h = _compute_h2h(cur, c_handle, o_handle) if o_handle else None
                return _fix_serialize_duel(row, h2h)

            # 后端兜底轮询降至 35 秒（大幅节省服务器 IP 的 CF API 配额），仅插件信号/前端探活变更时立即核验
            min_gap = 2 if fast_signal else (3 if force else 35)
            if now_sec < deadline_sec and (now_sec - last_polled_sec) < min_gap:
                h2h = _compute_h2h(cur, c_handle, o_handle)
                return _fix_serialize_duel(row, h2h)

            try:
                problems = json.loads(row[19] or "[]")
            except Exception:
                problems = []
            try:
                prev_standings = json.loads(row[20] or "{}")
            except Exception:
                prev_standings = {}

    prob_by_id = {str(p["id"]): p for p in problems if isinstance(p, dict) and p.get("id")}
    if now_sec >= deadline_sec:
        side_mode = "both"

    fetch_count = 20 if (fast_signal and side_mode != "both") else 45
    res_c = None
    res_o = None
    if side_mode == "both":
        with ThreadPoolExecutor(max_workers=2) as pool:
            fc = pool.submit(_fetch_cf_json_gzip, "user.status", {"handle": c_handle, "from": 1, "count": fetch_count}, 12)
            fo = pool.submit(_fetch_cf_json_gzip, "user.status", {"handle": o_handle, "from": 1, "count": fetch_count}, 12)
            res_c = fc.result()
            res_o = fo.result()
    elif side_mode == "creator":
        res_c = _fetch_cf_json_gzip("user.status", {"handle": c_handle, "from": 1, "count": fetch_count}, 12)
    else:
        res_o = _fetch_cf_json_gzip("user.status", {"handle": o_handle, "from": 1, "count": fetch_count}, 12)

    def _eval_side(subs_resp, side_name: str, handle: str):
        subs = subs_resp.get("result") if (subs_resp and isinstance(subs_resp.get("result"), list)) else []
        valid_subs = []
        for s in subs:
            if not isinstance(s, dict):
                continue
            ts = int(s.get("creationTimeSeconds") or 0)
            if ts < started_sec - 5 or ts > deadline_sec + 10:
                continue
            prob = s.get("problem") or {}
            pid = f"{prob.get('contestId')}{prob.get('index')}"
            if pid not in prob_by_id:
                continue
            valid_subs.append((int(s.get("id") or 0), ts, pid, str(s.get("verdict") or "")))
        valid_subs.sort(key=lambda x: x[0])

        per_prob: Dict[str, Dict[str, Any]] = {}
        for pid in prob_by_id:
            per_prob[pid] = {
                "solved": False,
                "ac_sec": None,
                "wrong": 0,
                "penalty": 0,
                "testing": False,
                "last_verdict": "",
            }

        events: List[Dict[str, Any]] = []
        for sub_id, ts, pid, verdict in valid_subs:
            st_p = per_prob[pid]
            if st_p["solved"]:
                continue
            elapsed = max(0, ts - started_sec)
            letter = prob_by_id[pid].get("letter", "")
            if verdict in ("", "TESTING"):
                st_p["testing"] = True
                st_p["last_verdict"] = "TESTING"
                continue
            if verdict == "COMPILATION_ERROR":
                st_p["last_verdict"] = "CE"
                continue
            if verdict == "OK":
                st_p["solved"] = True
                st_p["testing"] = False
                st_p["ac_sec"] = elapsed
                st_p["penalty"] = (elapsed // 60) + 20 * st_p["wrong"]
                st_p["last_verdict"] = "OK"
                events.append(
                    {
                        "sub_id": sub_id,
                        "ts_sec": elapsed,
                        "side": side_name,
                        "handle": handle,
                        "letter": letter,
                        "problem_id": pid,
                        "verdict": "OK",
                        "wrong": st_p["wrong"],
                        "penalty_add": st_p["penalty"],
                    }
                )
            else:
                st_p["wrong"] += 1
                st_p["testing"] = False
                st_p["last_verdict"] = verdict
                events.append(
                    {
                        "sub_id": sub_id,
                        "ts_sec": elapsed,
                        "side": side_name,
                        "handle": handle,
                        "letter": letter,
                        "problem_id": pid,
                        "verdict": verdict,
                        "wrong": st_p["wrong"],
                        "penalty_add": 0,
                    }
                )

        solved_cnt = sum(1 for v in per_prob.values() if v["solved"])
        total_pen = sum(v["penalty"] for v in per_prob.values() if v["solved"])
        last_ac = max([v["ac_sec"] for v in per_prob.values() if v["solved"] and v["ac_sec"] is not None] or [0])
        return per_prob, solved_cnt, total_pen, last_ac, events

    def _keep_side(side_name: str):
        per_prob = prev_standings.get(side_name) if isinstance(prev_standings.get(side_name), dict) else {}
        for pid in prob_by_id:
            if pid not in per_prob:
                per_prob[pid] = {"solved": False, "ac_sec": None, "wrong": 0, "penalty": 0, "testing": False, "last_verdict": ""}
        solved_cnt = sum(1 for v in per_prob.values() if isinstance(v, dict) and v.get("solved"))
        total_pen = sum(int(v.get("penalty") or 0) for v in per_prob.values() if isinstance(v, dict) and v.get("solved"))
        last_ac = int(prev_standings.get(f"{side_name}_last_ac") or 0)
        prev_ev = [e for e in (prev_standings.get("events") or []) if isinstance(e, dict) and e.get("side") == side_name]
        return per_prob, solved_cnt, total_pen, last_ac, prev_ev

    if side_mode in ("both", "creator") and res_c is not None:
        c_probs, c_solved, c_pen, c_last_ac, c_events = _eval_side(res_c, "creator", c_handle)
    else:
        c_probs, c_solved, c_pen, c_last_ac, c_events = _keep_side("creator")

    if side_mode in ("both", "opponent") and res_o is not None:
        o_probs, o_solved, o_pen, o_last_ac, o_events = _eval_side(res_o, "opponent", o_handle)
    else:
        o_probs, o_solved, o_pen, o_last_ac, o_events = _keep_side("opponent")

    all_events = sorted(c_events + o_events, key=lambda x: (x.get("ts_sec", 0), x.get("sub_id", 0)), reverse=True)[:40]
    standings_obj = {
        "creator": c_probs,
        "opponent": o_probs,
        "creator_last_ac": c_last_ac,
        "opponent_last_ac": o_last_ac,
        "events": all_events,
        "polled_at": int(time.time() * 1000),
    }

    p_count = len(problems) or int(row[15] or 4)
    both_ak = c_solved >= p_count and o_solved >= p_count
    time_up = now_sec >= deadline_sec
    should_finish = both_ak or time_up

    # 使用完整 ACID 事务保证 standings、duels.elo_settled、duel_ratings 与通知原子提交
    with get_db_tx() as (_conn, cur):
        cur.execute(
            """
            UPDATE duels
            SET standings_json = %s,
                creator_solved = %s,
                creator_penalty = %s,
                opponent_solved = %s,
                opponent_penalty = %s,
                last_polled_at = NOW()
            WHERE id = %s AND status = 'running'
            """,
            (json.dumps(standings_obj, ensure_ascii=False), c_solved, c_pen, o_solved, o_pen, duel_id),
        )
        updated_running = (cur.rowcount or 0) > 0

        if should_finish and updated_running:
            if c_solved != o_solved:
                winner = "creator" if c_solved > o_solved else "opponent"
            elif c_pen != o_pen:
                winner = "creator" if c_pen < o_pen else "opponent"
            elif c_last_ac != o_last_ac:
                winner = "creator" if c_last_ac < o_last_ac else "opponent"
            else:
                winner = "draw"
            reason = "completed" if both_ak else "time_up"
            elo_res = _settle_duel_elo_locked(
                cur,
                duel_id,
                c_handle,
                row[6] or "",
                int(row[7] or 0),
                o_handle,
                row[11] or "",
                int(row[12] or 0),
                winner,
                reason,
                c_solved,
                o_solved,
                problem_count=p_count,
                rating_max=int(row[17] or 2000),
                problems=problems,
                standings=standings_obj,
            )
            score_txt = f"{c_handle} {c_solved}题({c_pen}分) vs {o_handle} {o_solved}题({o_pen}分)"
            win_label = "平局" if winner == "draw" else f"{c_handle if winner == 'creator' else o_handle} 获胜"
            for target_hl, d_elo, perf_v in (
                (c_handle.lower(), elo_res["creator_elo_after"] - elo_res["creator_elo_before"], elo_res.get("creator_perf", 0)),
                (o_handle.lower(), elo_res["opponent_elo_after"] - elo_res["opponent_elo_before"], elo_res.get("opponent_perf", 0)),
            ):
                sign = f"+{d_elo}" if d_elo > 0 else str(d_elo)
                perf_txt = f" · Perf {perf_v}" if perf_v > 0 else ""
                _push_user_notice(
                    cur,
                    target_hl,
                    "duel_finished",
                    f"⚔️ 对战结算：{win_label}",
                    f"{score_txt} · Duel Rating {sign}{perf_txt}",
                    {"duel_code": clean},
                )

        cur.execute(DUEL_SELECT_SQL + " WHERE id = %s", (duel_id,))
        updated = cur.fetchone()
        h2h = _compute_h2h(cur, c_handle, o_handle)
        serialized = _fix_serialize_duel(updated, h2h)

    publish_duel_update(redis_client, clean, serialized)
    return serialized



@router.get("/api/v1/duels/overview")
def duels_overview(authorization: Optional[str] = Header(default=None)):
    raw = extract_bearer_token(authorization)
    acc = None
    with get_db() as conn:
        with conn.cursor() as cur:
            if raw:
                acc = find_account_by_raw_token(cur, raw)

            # 全局 Duel ELO 排行榜（前 30 名）
            cur.execute(
                """
                SELECT handle, avatar, cf_rating, elo, peak_elo, wins, losses, draws, streak, best_streak, total_solved
                FROM duel_ratings
                WHERE (wins + losses + draws) > 0
                ORDER BY elo DESC, wins DESC, total_solved DESC
                LIMIT 30
                """
            )
            leaderboard = []
            for idx, r in enumerate(cur.fetchall(), start=1):
                elo = int(r[3] or DUEL_DEFAULT_ELO)
                leaderboard.append(
                    {
                        "rank": idx,
                        "handle": r[0],
                        "avatar": r[1] or "",
                        "cf_rating": int(r[2] or 0),
                        "elo": elo,
                        "peak_elo": int(r[4] or elo),
                        "wins": int(r[5] or 0),
                        "losses": int(r[6] or 0),
                        "draws": int(r[7] or 0),
                        "streak": int(r[8] or 0),
                        "best_streak": int(r[9] or 0),
                        "total_solved": int(r[10] or 0),
                        "tier": _duel_tier(elo),
                    }
                )

            my_rating = None
            active_duels = []
            history_duels = []
            if acc and acc["is_verified"] and acc["verified_handle"]:
                hl = acc["verified_handle"].lower()
                cur.execute(
                    """
                    SELECT handle, avatar, cf_rating, elo, peak_elo, wins, losses, draws, streak, best_streak, total_solved
                    FROM duel_ratings
                    WHERE handle_lower = %s
                    """,
                    (hl,),
                )
                mr = cur.fetchone()
                if mr:
                    elo = int(mr[3] or DUEL_DEFAULT_ELO)
                    my_rating = {
                        "handle": mr[0],
                        "avatar": mr[1] or "",
                        "cf_rating": int(mr[2] or 0),
                        "elo": elo,
                        "peak_elo": int(mr[4] or elo),
                        "wins": int(mr[5] or 0),
                        "losses": int(mr[6] or 0),
                        "draws": int(mr[7] or 0),
                        "streak": int(mr[8] or 0),
                        "best_streak": int(mr[9] or 0),
                        "total_solved": int(mr[10] or 0),
                        "tier": _duel_tier(elo),
                    }
                else:
                    my_rating = {
                        "handle": acc["verified_handle"],
                        "avatar": "",
                        "cf_rating": 0,
                        "elo": DUEL_DEFAULT_ELO,
                        "peak_elo": DUEL_DEFAULT_ELO,
                        "wins": 0,
                        "losses": 0,
                        "draws": 0,
                        "streak": 0,
                        "best_streak": 0,
                        "total_solved": 0,
                        "tier": _duel_tier(DUEL_DEFAULT_ELO),
                    }

                cur.execute(
                    DUEL_SELECT_SQL
                    + """
                    WHERE (creator_handle_lower = %s OR opponent_handle_lower = %s)
                      AND status IN ('pending', 'running')
                    ORDER BY created_at DESC
                    LIMIT 20
                    """,
                    (hl, hl),
                )
                active_duels = [_fix_serialize_duel(r) for r in cur.fetchall()]

                cur.execute(
                    DUEL_SELECT_SQL
                    + """
                    WHERE (creator_handle_lower = %s OR opponent_handle_lower = %s)
                      AND status IN ('finished', 'declined', 'cancelled')
                    ORDER BY COALESCE(ended_at, created_at) DESC
                    LIMIT 25
                    """,
                    (hl, hl),
                )
                history_duels = [_fix_serialize_duel(r) for r in cur.fetchall()]

            # 全站最近完成的 10 场公开对战（观战/热闹氛围）
            cur.execute(
                DUEL_SELECT_SQL
                + """
                WHERE status IN ('running', 'finished')
                ORDER BY COALESCE(started_at, created_at) DESC
                LIMIT 10
                """
            )
            recent_public = [_fix_serialize_duel(r) for r in cur.fetchall()]

    return {
        "my_rating": my_rating,
        "active_duels": active_duels,
        "history_duels": history_duels,
        "leaderboard": leaderboard,
        "recent_public": recent_public,
    }


@router.get("/api/v1/duels/h2h/{handle_a}/{handle_b}")
def duel_h2h(handle_a: str, handle_b: str):
    with get_db() as conn:
        with conn.cursor() as cur:
            h2h = _compute_h2h(cur, handle_a, handle_b)
            cur.execute(
                "SELECT handle_lower, elo, wins, losses, draws FROM duel_ratings WHERE handle_lower IN (%s, %s)",
                (handle_a.lower(), handle_b.lower()),
            )
            elo_map = {r[0]: {"elo": int(r[1]), "wins": int(r[2]), "losses": int(r[3]), "draws": int(r[4]), "tier": _duel_tier(int(r[1]))} for r in cur.fetchall()}
    return {
        "h2h": h2h,
        "elo_a": elo_map.get(handle_a.lower(), {"elo": DUEL_DEFAULT_ELO, "wins": 0, "losses": 0, "draws": 0, "tier": _duel_tier(DUEL_DEFAULT_ELO)}),
        "elo_b": elo_map.get(handle_b.lower(), {"elo": DUEL_DEFAULT_ELO, "wins": 0, "losses": 0, "draws": 0, "tier": _duel_tier(DUEL_DEFAULT_ELO)}),
    }


@router.post("/api/v1/duels")
def create_duel(req: DuelCreateReq, account: Dict[str, Any] = Depends(require_verified_account)):
    c_handle = account["verified_handle"]
    c_hl = c_handle.lower()
    raw_opp = req.opponent_handle.strip()
    is_open = not bool(raw_opp)

    if raw_opp:
        if not HANDLE_RE.match(raw_opp):
            raise HTTPException(status_code=400, detail="对手 CF 用户名格式不正确")
        if raw_opp.lower() == c_hl:
            raise HTTPException(status_code=400, detail="不能向自己发起好友对战")

    # 拉取发起者（及指定对手）CF 信息
    handles_q = f"{c_handle};{raw_opp}" if raw_opp else c_handle
    info_data = fetch_cf_api_json("user.info", {"handles": handles_q}, timeout=10)
    users = info_data.get("result") or []
    info_map = {str(u.get("handle") or "").lower(): u for u in users if isinstance(u, dict)}

    c_info = info_map.get(c_hl) or {}
    c_avatar = str(c_info.get("titlePhoto") or c_info.get("avatar") or "")
    c_cf_rating = int(c_info.get("rating") or 0)

    o_handle = ""
    o_hl = ""
    o_avatar = ""
    o_cf_rating = 0
    if raw_opp:
        o_info = info_map.get(raw_opp.lower())
        if not o_info:
            raise HTTPException(status_code=404, detail=f"未找到 Codeforces 用户：{raw_opp}")
        o_handle = str(o_info.get("handle") or raw_opp)
        o_hl = o_handle.lower()
        o_avatar = str(o_info.get("titlePhoto") or o_info.get("avatar") or "")
        o_cf_rating = int(o_info.get("rating") or 0)

    if req.rating_mode.strip().lower() == "auto":
        rmin, rmax = _compute_auto_rating_range(c_cf_rating, o_cf_rating, req.problem_count)
    else:
        rmin = max(800, min(3500, req.rating_min))
        rmax = max(rmin, min(3500, req.rating_max))

    duel_id = f"duel_{secrets.token_hex(8)}"
    with get_db() as conn:
        with conn.cursor() as cur:
            code = _gen_duel_code(cur)
            c_elo_row = _ensure_duel_rating_row(cur, c_handle, c_avatar, c_cf_rating)
            o_elo_val = DUEL_DEFAULT_ELO
            if o_handle:
                o_elo_row = _ensure_duel_rating_row(cur, o_handle, o_avatar, o_cf_rating)
                o_elo_val = o_elo_row["elo"]

            cur.execute(
                """
                INSERT INTO duels (
                    id, code, status,
                    creator_account_id, creator_handle, creator_handle_lower, creator_avatar, creator_cf_rating,
                    opponent_handle, opponent_handle_lower, opponent_avatar, opponent_cf_rating,
                    is_open_invite, problem_count, duration_min, rating_min, rating_max, tag_filter, min_contest_id,
                    creator_elo_before, creator_elo_after, opponent_elo_before, opponent_elo_after
                )
                VALUES (
                    %s, %s, 'pending',
                    %s, %s, %s, %s, %s,
                    %s, %s, %s, %s,
                    %s, %s, %s, %s, %s, %s, %s,
                    %s, %s, %s, %s
                )
                """,
                (
                    duel_id, code,
                    account["id"], c_handle, c_hl, c_avatar, c_cf_rating,
                    o_handle, o_hl, o_avatar, o_cf_rating,
                    is_open, req.problem_count, req.duration_min, rmin, rmax, req.tag_filter.strip(), req.min_contest_id,
                    c_elo_row["elo"], c_elo_row["elo"], o_elo_val, o_elo_val,
                ),
            )

            if o_hl:
                tag_txt = f" · 专题 {req.tag_filter.strip()}" if req.tag_filter.strip() else ""
                _push_user_notice(
                    cur,
                    o_hl,
                    "duel_invite",
                    f"⚔️ {c_handle} 向你发起 1v1 竞速对战",
                    f"{req.problem_count} 题 · {req.duration_min} 分钟 · 难度 {rmin}-{rmax}{tag_txt}",
                    {"duel_code": code, "creator_handle": c_handle},
                )

            cur.execute(DUEL_SELECT_SQL + " WHERE id = %s", (duel_id,))
            row = cur.fetchone()
            h2h = _compute_h2h(cur, c_handle, o_handle) if o_handle else None
    return _fix_serialize_duel(row, h2h)


@router.get("/api/v1/duels/my-active")
def get_my_active_duels(account: Dict[str, Any] = Depends(require_verified_account)):
    """供油猴插件快速查询当前用户是否有进行中的 1v1 对战（纯查库，零 CF API 消耗）。"""
    hl = account["verified_handle"].lower()
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT code, creator_handle, opponent_handle, problems_json,
                       EXTRACT(EPOCH FROM started_at)::BIGINT, duration_min
                FROM duels
                WHERE status = 'running'
                  AND (creator_handle_lower = %s OR opponent_handle_lower = %s)
                ORDER BY started_at DESC
                LIMIT 5
                """,
                (hl, hl),
            )
            active = []
            for r in cur.fetchall():
                try:
                    probs = json.loads(r[3] or "[]")
                except Exception:
                    probs = []
                started_ms = int(r[4] or 0) * 1000
                dur_min = int(r[5] or 45)
                active.append(
                    {
                        "code": r[0],
                        "creator_handle": r[1],
                        "opponent_handle": r[2],
                        "problem_ids": [str(p.get("id")) for p in probs if isinstance(p, dict) and p.get("id")],
                        "started_at": started_ms,
                        "deadline_at": started_ms + dur_min * 60 * 1000 if started_ms else 0,
                    }
                )
    return {"ok": True, "active": active}


@router.post("/api/v1/duels/notify-submit")
def notify_duel_submit(
    req: Optional[DuelNotifySubmitReq] = Body(default=None),
    account: Dict[str, Any] = Depends(require_verified_account),
):
    """油猴插件在 CF 检测到新提交或判题结果后主动发信号，后端立即定向单边核验（秒级更新 + 防作弊 + 极低频率）。"""
    hl = account["verified_handle"].lower()
    req_code = (req.duel_code.strip().upper() if (req and req.duel_code) else "")
    req_pid = (req.problem_id.strip().upper() if (req and req.problem_id) else "")

    targets: List[Tuple[str, str]] = []
    with get_db() as conn:
        with conn.cursor() as cur:
            if req_code:
                cur.execute(
                    """
                    SELECT code, creator_handle_lower, opponent_handle_lower, problems_json
                    FROM duels
                    WHERE UPPER(code) = %s AND status = 'running'
                    """,
                    (req_code,),
                )
            else:
                cur.execute(
                    """
                    SELECT code, creator_handle_lower, opponent_handle_lower, problems_json
                    FROM duels
                    WHERE status = 'running'
                      AND (creator_handle_lower = %s OR opponent_handle_lower = %s)
                    ORDER BY started_at DESC
                    LIMIT 5
                    """,
                    (hl, hl),
                )
            for r in cur.fetchall():
                dcode, c_hl, o_hl, pjson = r
                if hl not in (c_hl, o_hl):
                    continue
                if req_pid:
                    try:
                        pids = {str(p.get("id", "")).upper() for p in json.loads(pjson or "[]") if isinstance(p, dict)}
                    except Exception:
                        pids = set()
                    if pids and req_pid not in pids:
                        continue
                my_side = "creator" if hl == c_hl else "opponent"
                targets.append((dcode, my_side))

    updated_duels = []
    for dcode, my_side in targets:
        try:
            updated_duels.append(_poll_and_update_duel(dcode, force=True, target_side=my_side, fast_signal=True))
        except Exception:
            pass

    return {"ok": True, "matched": len(updated_duels), "duels": updated_duels}


@router.get("/api/v1/duels/{code}/stream")
async def stream_duel_updates(code: str):
    """SSE 实时对战状态流：基于 Redis Pub/Sub，亚秒级推送应战/提交/结算事件。"""
    initial = await asyncio.to_thread(_poll_and_update_duel, code, False, "both", False)
    return StreamingResponse(
        iter_duel_sse_events(REDIS_URL, code, initial),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/api/v1/duels/{code}")
def get_duel_detail(code: str):
    return _poll_and_update_duel(code, force=False, target_side="both", fast_signal=False)


@router.post("/api/v1/duels/{code}/refresh")
def refresh_duel_detail(code: str, request: Request, req: Optional[DuelRefreshReq] = Body(default=None)):
    enforce_rate_limit(
        redis_client,
        "duel_refresh",
        f"{get_client_ip(request)}:{code.strip().upper()}",
        limit=25,
        window_sec=60,
        detail="对战刷新过于频繁，请稍候几秒再试",
    )
    side = (req.side if req else "both") or "both"
    from_probe = bool(req.from_client_probe) if req else False
    return _poll_and_update_duel(code, force=True, target_side=side, fast_signal=from_probe)


@router.post("/api/v1/duels/{code}/accept")
def accept_duel(code: str, account: Dict[str, Any] = Depends(require_verified_account)):
    clean = code.strip().upper()
    o_handle = account["verified_handle"]
    o_hl = o_handle.lower()

    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute(DUEL_SELECT_SQL + " WHERE UPPER(code) = %s", (clean,))
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="对战房间不存在")
            if row[2] != "pending":
                raise HTTPException(status_code=400, detail="该对战已开始或已结束")
            if row[5] == o_hl:
                raise HTTPException(status_code=400, detail="不能自己接受自己发起的对战")
            if not row[13] and row[10] and row[10] != o_hl:
                raise HTTPException(status_code=403, detail=f"该约战仅限 {row[9]} 接受")

            duel_id = row[0]
            c_handle = row[4]
            c_cf_rating = int(row[7] or 0)
            p_count = int(row[15] or 4)
            rmin = int(row[16] or 1400)
            rmax = int(row[17] or 2000)
            tag_filter = row[18] or ""
            is_open = bool(row[13])
            cur.execute("SELECT min_contest_id FROM duels WHERE id = %s", (duel_id,))
            mc_row = cur.fetchone()
            min_cid = int(mc_row[0] or 1200) if mc_row else 1200

    # 拉取应战者 CF 信息（开放链接约战时重算自动难度）
    o_avatar = row[11] or ""
    o_cf_rating = int(row[12] or 0)
    if not o_avatar or o_cf_rating == 0:
        oi = _fetch_cf_json_gzip("user.info", {"handles": o_handle}, timeout=10)
        if oi and isinstance(oi.get("result"), list) and oi["result"]:
            u = oi["result"][0]
            o_avatar = str(u.get("titlePhoto") or u.get("avatar") or "")
            o_cf_rating = int(u.get("rating") or 0)

    if is_open and rmin == _compute_auto_rating_range(c_cf_rating, 0, p_count)[0]:
        rmin, rmax = _compute_auto_rating_range(c_cf_rating, o_cf_rating, p_count)

    # 抽取双方均未做过的梯度好题
    problems = _pick_duel_problems(c_handle, o_handle, p_count, rmin, rmax, tag_filter, min_cid)

    init_standings = {
        "creator": {p["id"]: {"solved": False, "ac_sec": None, "wrong": 0, "penalty": 0, "testing": False, "last_verdict": ""} for p in problems},
        "opponent": {p["id"]: {"solved": False, "ac_sec": None, "wrong": 0, "penalty": 0, "testing": False, "last_verdict": ""} for p in problems},
        "creator_last_ac": 0,
        "opponent_last_ac": 0,
        "events": [],
        "polled_at": int(time.time() * 1000),
    }

    with get_db_tx() as (_conn, cur):
        c_elo_row = _ensure_duel_rating_row(cur, c_handle, row[6] or "", c_cf_rating)
        o_elo_row = _ensure_duel_rating_row(cur, o_handle, o_avatar, o_cf_rating)

        cur.execute(
            """
            UPDATE duels
            SET status = 'running',
                opponent_account_id = %s,
                opponent_handle = %s,
                opponent_handle_lower = %s,
                opponent_avatar = %s,
                opponent_cf_rating = %s,
                rating_min = %s,
                rating_max = %s,
                problem_count = %s,
                problems_json = %s,
                standings_json = %s,
                creator_elo_before = %s,
                creator_elo_after = %s,
                opponent_elo_before = %s,
                opponent_elo_after = %s,
                started_at = NOW(),
                last_polled_at = NOW()
            WHERE id = %s AND status = 'pending'
            """,
            (
                account["id"], o_handle, o_hl, o_avatar, o_cf_rating,
                rmin, rmax, len(problems),
                json.dumps(problems, ensure_ascii=False),
                json.dumps(init_standings, ensure_ascii=False),
                c_elo_row["elo"], c_elo_row["elo"],
                o_elo_row["elo"], o_elo_row["elo"],
                duel_id,
            ),
        )
        if (cur.rowcount or 0) == 0:
            raise HTTPException(status_code=409, detail="该对战已被接受或已取消")

        _push_user_notice(
            cur,
            c_handle.lower(),
            "duel_started",
            f"🔥 {o_handle} 已应战，对战正式开打！",
            f"房间 {clean} 已抽题并开始倒计时，快去抢占先机！",
            {"duel_code": clean},
        )

        cur.execute(DUEL_SELECT_SQL + " WHERE id = %s", (duel_id,))
        updated = cur.fetchone()
        h2h = _compute_h2h(cur, c_handle, o_handle)
        serialized = _fix_serialize_duel(updated, h2h)

    publish_duel_update(redis_client, clean, serialized)
    return serialized



@router.post("/api/v1/duels/{code}/decline")
def decline_duel(code: str, account: Dict[str, Any] = Depends(require_verified_account)):
    clean = code.strip().upper()
    hl = account["verified_handle"].lower()
    with get_db_tx() as (_conn, cur):
        cur.execute(
            "SELECT id, status, creator_handle_lower, opponent_handle_lower FROM duels WHERE UPPER(code) = %s FOR UPDATE",
            (clean,),
        )
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="对战不存在")
        if row[1] != "pending":
            raise HTTPException(status_code=400, detail="该约战已不在等待状态")
        if row[3] != hl:
            raise HTTPException(status_code=403, detail="只有被邀请方可婉拒此约战")
        cur.execute(
            "UPDATE duels SET status = 'declined', finish_reason = 'declined', ended_at = NOW() WHERE id = %s",
            (row[0],),
        )
        _push_user_notice(
            cur,
            row[2],
            "duel_declined",
            f"{account['verified_handle']} 婉拒了你的约战",
            f"房间 {clean} 已关闭，可以稍后再约。",
            {"duel_code": clean},
        )
        cur.execute(DUEL_SELECT_SQL + " WHERE id = %s", (row[0],))
        updated = cur.fetchone()
        h2h = _compute_h2h(cur, updated[4], updated[9])
        serialized = _fix_serialize_duel(updated, h2h)

    publish_duel_update(redis_client, clean, serialized)
    return {"ok": True}


@router.post("/api/v1/duels/{code}/cancel")
def cancel_duel(code: str, account: Dict[str, Any] = Depends(require_verified_account)):
    clean = code.strip().upper()
    hl = account["verified_handle"].lower()
    with get_db_tx() as (_conn, cur):
        cur.execute(
            """
            SELECT id, status, creator_handle_lower, opponent_handle_lower,
                   creator_solved, opponent_solved,
                   EXTRACT(EPOCH FROM started_at)::BIGINT
            FROM duels WHERE UPPER(code) = %s FOR UPDATE
            """,
            (clean,),
        )
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="对战不存在")
        duel_id, status, c_hl, o_hl, cs, os_, started_sec = row
        if status == "pending":
            if c_hl != hl:
                raise HTTPException(status_code=403, detail="只有发起者可以取消等待中的约战")
        elif status == "running":
            if hl not in (c_hl, o_hl):
                raise HTTPException(status_code=403, detail="你不是本场对战参与者")
            elapsed = int(time.time()) - int(started_sec or 0)
            if (int(cs or 0) + int(os_ or 0)) > 0 or elapsed > 120:
                raise HTTPException(status_code=400, detail="开赛超过 2 分钟或已有过题时不能无责取消，请使用「认输」")
        else:
            raise HTTPException(status_code=400, detail="对战已结束")

        cur.execute(
            "UPDATE duels SET status = 'cancelled', finish_reason = 'cancelled', ended_at = NOW() WHERE id = %s",
            (duel_id,),
        )
        cur.execute(DUEL_SELECT_SQL + " WHERE id = %s", (duel_id,))
        updated = cur.fetchone()
        h2h = _compute_h2h(cur, updated[4], updated[9])
        serialized = _fix_serialize_duel(updated, h2h)

    publish_duel_update(redis_client, clean, serialized)
    return {"ok": True}


@router.post("/api/v1/duels/{code}/resign")
def resign_duel(code: str, account: Dict[str, Any] = Depends(require_verified_account)):
    clean = code.strip().upper()
    hl = account["verified_handle"].lower()

    # 认输前先强制同步一次最新提交，避免刚交 AC 误判
    _poll_and_update_duel(clean, force=True)

    # 认输与 ELO 结算包进完整 ACID 事务，防止半截状态
    with get_db_tx() as (_conn, cur):
        cur.execute(DUEL_SELECT_SQL + " WHERE UPPER(code) = %s FOR UPDATE", (clean,))
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="对战不存在")
        if row[2] != "running":
            return _fix_serialize_duel(row, _compute_h2h(cur, row[4], row[9]) if row[9] else None)

        c_hl, o_hl = row[5], row[10]
        if hl not in (c_hl, o_hl):
            raise HTTPException(status_code=403, detail="只有对战双方可以认输")

        is_creator = hl == c_hl
        winner_side = "opponent" if is_creator else "creator"
        reason = "resign_creator" if is_creator else "resign_opponent"
        c_solved = int(row[23] or 0)
        o_solved = int(row[25] or 0)
        started_sec = int(row[33] or 0)
        elapsed = int(time.time()) - started_sec

        # 若开赛不足 60 秒且双方都还没过题，视为流局取消不计 ELO
        if elapsed < 60 and c_solved == 0 and o_solved == 0:
            cur.execute(
                "UPDATE duels SET status = 'cancelled', finish_reason = 'cancelled', ended_at = NOW() WHERE id = %s",
                (row[0],),
            )
        else:
            try:
                r_probs = json.loads(row[19] or "[]")
            except Exception:
                r_probs = []
            try:
                r_stand = json.loads(row[20] or "{}")
            except Exception:
                r_stand = {}
            elo_res = _settle_duel_elo_locked(
                cur,
                row[0],
                row[4],
                row[6] or "",
                int(row[7] or 0),
                row[9],
                row[11] or "",
                int(row[12] or 0),
                winner_side,
                reason,
                c_solved,
                o_solved,
                problem_count=int(row[15] or len(r_probs) or 4),
                rating_max=int(row[17] or 2000),
                problems=r_probs,
                standings=r_stand,
            )
            other_hl = o_hl if is_creator else c_hl
            other_delta = (
                elo_res["opponent_elo_after"] - elo_res["opponent_elo_before"]
                if is_creator
                else elo_res["creator_elo_after"] - elo_res["creator_elo_before"]
            )
            other_perf = elo_res.get("opponent_perf", 0) if is_creator else elo_res.get("creator_perf", 0)
            sign = f"+{other_delta}" if other_delta >= 0 else str(other_delta)
            perf_txt = f" · Perf {other_perf}" if other_perf > 0 else ""
            _push_user_notice(
                cur,
                other_hl,
                "duel_finished",
                f"🏆 对手 {account['verified_handle']} 认输，你赢得本场对战！",
                f"房间 {clean} 已结算 · Duel Rating {sign}{perf_txt}",
                {"duel_code": clean},
            )

        cur.execute(DUEL_SELECT_SQL + " WHERE id = %s", (row[0],))
        updated = cur.fetchone()
        h2h = _compute_h2h(cur, updated[4], updated[9])
        serialized = _fix_serialize_duel(updated, h2h)

    publish_duel_update(redis_client, clean, serialized)
    return serialized


