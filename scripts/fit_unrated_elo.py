#!/usr/bin/env python3
"""
无官方 Rating / Tag 区域赛题（如 ICPC 区域赛 1938F 等）Elo 难度拟合 + TF-IDF 协同过滤标签推断脚本。

算法原理：
1. 1PL-IRT / Elo 难度估计：
   - 对已知官方 rating 的题目拟合全站 log(solvedCount) + contest_id + index 位置的多元回归先验 mu_prior；
   - 若题目在 Item-CF 相似表中有已评分邻居，结合邻居相似度加权评分作为强协同先验；
   - 若传入真实选手做题观测（(user_theta, solved_flag)），使用带高斯先验的一维牛顿法求解 1PL-IRT 最大后验难度 b_hat：
     P(AC | theta_i, b_j) = 1 / (1 + 10^((b_j - theta_i)/400))；
   - 否则结合同场比赛有评分题（或同场各题 solvedCount 梯度）+ Item-CF 邻居平滑求解，并四舍五入至 100 分档。
2. 无监督 TF-IDF 加权协同标签推断：
   - 利用 Item-CF 邻居标签频次除以全局 IDF，过滤掉 implementation/math 等高频泛标签噪声，保留高区分度算法标签。
"""

import argparse
import json
import math
import os
import time
from collections import Counter, defaultdict
from typing import Any, Dict, List, Optional, Tuple

CF_ELO_ALPHA = math.log(10.0) / 400.0
GENERIC_TAGS = {"implementation", "brute force", "special", "*special"}


def sigmoid(x: float) -> float:
    if x >= 0.0:
        return 1.0 / (1.0 + math.exp(-min(x, 30.0)))
    z = math.exp(max(x, -30.0))
    return z / (1.0 + z)


def fit_elo_newton_map(
    observations: List[Tuple[float, float, float]],
    prior_mean: float,
    prior_sigma: float = 260.0,
) -> float:
    """
    Newton-Raphson MAP solver for item difficulty b_j given observations [(theta_i, y_i, weight_i)].
    """
    b = max(800.0, min(3500.0, prior_mean))
    inv_var = 1.0 / (prior_sigma * prior_sigma)
    a2 = CF_ELO_ALPHA * CF_ELO_ALPHA

    for _ in range(15):
        grad = -(b - prior_mean) * inv_var
        hess = -inv_var
        for theta, y, w in observations:
            p = sigmoid(CF_ELO_ALPHA * (theta - b))
            # d/db [ y*ln(p) + (1-y)*ln(1-p) ] = alpha * (p - y)
            grad += w * CF_ELO_ALPHA * (p - y)
            hess -= w * a2 * p * (1.0 - p)
        if abs(hess) < 1e-12:
            break
        step = grad / hess
        b = max(800.0, min(3500.0, b - step))
        if abs(step) < 0.05:
            break
    return b


def fit_global_solved_model(rated_probs: List[Dict[str, Any]]) -> Tuple[float, float, float]:
    """
    拟合全局基础线性先验: rating ≈ c0 + c1 * log1p(solved) + c2 * (contest_id / 1000.0)
    通过 3x3 正规方程闭式求解（零 numpy 依赖）。
    """
    xs: List[Tuple[float, float, float]] = []
    ys: List[float] = []
    for p in rated_probs:
        r = int(p.get("rating") or 0)
        sc = int(p.get("solvedCount") or 0)
        cid = int(p.get("contestId") or 0)
        if r < 800 or sc <= 0 or cid <= 0:
            continue
        xs.append((1.0, math.log1p(sc), cid / 1000.0))
        ys.append(float(r))

    if len(xs) < 20:
        return (2650.0, -185.0, 60.0)

    # Normal equations A * coef = b (3x3)
    A = [[0.0] * 3 for _ in range(3)]
    B = [0.0] * 3
    for row, y in zip(xs, ys):
        for i in range(3):
            B[i] += row[i] * y
            for j in range(3):
                A[i][j] += row[i] * row[j]
    # Ridge regularization
    for i in range(3):
        A[i][i] += 1e-3

    # Gaussian elimination
    aug = [A[i] + [B[i]] for i in range(3)]
    for i in range(3):
        piv = max(range(i, 3), key=lambda r: abs(aug[r][i]))
        aug[i], aug[piv] = aug[piv], aug[i]
        div = aug[i][i]
        for j in range(i, 4):
            aug[i][j] /= div
        for r in range(3):
            if r != i:
                fac = aug[r][i]
                for j in range(i, 4):
                    aug[r][j] -= fac * aug[i][j]
    return (aug[0][3], aug[1][3], aug[2][3])


def run_fit(
    problems_path: str,
    sim_path: str,
    out_path: str,
    min_solved: int = 8,
) -> Dict[str, Any]:
    with open(problems_path, "r", encoding="utf-8") as f:
        pdata = json.load(f)

    solved_map: Dict[str, int] = {}
    for st in pdata.get("problemStatistics", []):
        cid = st.get("contestId")
        idx = st.get("index")
        if cid and idx:
            solved_map[f"{cid}{idx}"] = int(st.get("solvedCount") or 0)

    probs_by_id: Dict[str, Dict[str, Any]] = {}
    by_contest: Dict[int, List[Dict[str, Any]]] = defaultdict(list)
    rated_list: List[Dict[str, Any]] = []
    unrated_list: List[Dict[str, Any]] = []
    tag_doc_freq: Counter = Counter()

    for raw in pdata.get("problems", []):
        cid = int(raw.get("contestId") or 0)
        idx = str(raw.get("index") or "")
        if cid <= 0 or not idx:
            continue
        pid = f"{cid}{idx}"
        tags = [str(t) for t in (raw.get("tags") or []) if t]
        rating = int(raw.get("rating") or 0)
        sc = solved_map.get(pid, 0)
        entry = {
            "id": pid,
            "contestId": cid,
            "index": idx,
            "name": raw.get("name") or pid,
            "rating": rating,
            "solvedCount": sc,
            "tags": tags,
        }
        probs_by_id[pid] = entry
        by_contest[cid].append(entry)
        for t in set(tags):
            tag_doc_freq[t] += 1
        if rating > 0:
            rated_list.append(entry)
        else:
            unrated_list.append(entry)

    sim_items: Dict[str, List[Tuple[str, float]]] = {}
    if sim_path and os.path.exists(sim_path):
        with open(sim_path, "r", encoding="utf-8") as f:
            sraw = json.load(f)
        items_obj = {}
        if isinstance(sraw, dict):
            if isinstance(sraw.get("similarities"), dict):
                items_obj = sraw["similarities"]
            elif isinstance(sraw.get("items"), dict):
                items_obj = sraw["items"]
            else:
                items_obj = sraw
        for k, arr in items_obj.items():
            if not isinstance(arr, list):
                continue
            parsed = []
            for el in arr:
                if isinstance(el, list) and len(el) >= 2:
                    parsed.append((str(el[0]), float(el[1])))
                elif isinstance(el, dict) and el.get("id"):
                    parsed.append((str(el["id"]), float(el.get("score") or 0.5)))
            if parsed:
                sim_items[str(k)] = parsed

    c0, c1, c2 = fit_global_solved_model(rated_list)
    total_docs = max(1, len(probs_by_id))

    # 校验回归模型在已知题上的 MAE（作为质量基准报告）
    mae_acc = 0.0
    mae_n = 0
    for p in rated_list:
        if p["solvedCount"] >= min_solved:
            pred = max(800.0, min(3500.0, c0 + c1 * math.log1p(p["solvedCount"]) + c2 * (p["contestId"] / 1000.0)))
            mae_acc += abs(pred - p["rating"])
            mae_n += 1
    global_mae = round(mae_acc / max(1, mae_n), 1)

    output_probs: Dict[str, Dict[str, Any]] = {}
    target_candidates = [
        p for p in probs_by_id.values()
        if "*special" not in p["tags"] and p["solvedCount"] >= min_solved and (p["rating"] <= 0 or not p["tags"])
    ]
    unrated_fitted = 0
    untagged_inferred = 0

    for p in target_candidates:
        sc = p["solvedCount"]
        cid = p["contestId"]
        pid = p["id"]
        needs_rating = (p["rating"] <= 0)
        needs_tags = (not p["tags"])

        # 1. 全局 log(solvedCount) + contestId 回归先验（用于无官方分题）
        base_prior = c0 + c1 * math.log1p(sc) + c2 * (cid / 1000.0)
        contest_peers = by_contest.get(cid, [])
        rated_peers = [x for x in contest_peers if x["rating"] > 0 and x["solvedCount"] > 0]

        observations: List[Tuple[float, float, float]] = []
        prior_mean = max(900.0, min(3400.0, base_prior))
        confidence = 0.55

        if needs_rating:
            if rated_peers:
                est_votes = []
                for rp in rated_peers:
                    ratio_delta = c1 * (math.log1p(sc) - math.log1p(rp["solvedCount"]))
                    est_votes.append(rp["rating"] + ratio_delta)
                prior_mean = sum(est_votes) / len(est_votes)
                confidence = max(confidence, 0.72)
            elif len(contest_peers) >= 6:
                sorted_sc = sorted((x["solvedCount"] for x in contest_peers), reverse=True)
                rank_pos = sum(1 for v in sorted_sc if v > sc)
                frac = rank_pos / float(max(1, len(sorted_sc) - 1))
                icpc_prior = 1400.0 + frac * 1500.0
                prior_mean = 0.45 * prior_mean + 0.55 * icpc_prior
                confidence = max(confidence, 0.65)

        # 2. Item-CF 邻居构造伪 IRT 观测并做 Newton-Raphson MAP 融合 + TF-IDF 标签投票
        nbs = sim_items.get(pid, [])
        nb_tag_scores: Counter = Counter()
        rated_nb_count = 0
        for nb_id, sim_sc in nbs[:15]:
            nb = probs_by_id.get(nb_id)
            if not nb:
                continue
            if needs_rating and nb["rating"] > 0:
                rated_nb_count += 1
                w = max(0.15, min(1.5, sim_sc * 1.4))
                observations.append((float(nb["rating"]) + 120.0, 1.0, w))
                observations.append((float(nb["rating"]) - 120.0, 0.0, w))
            if needs_tags:
                for tg in nb["tags"]:
                    if tg in GENERIC_TAGS:
                        continue
                    idf = math.log((total_docs + 1.0) / (tag_doc_freq.get(tg, 1) + 1.0)) + 0.5
                    nb_tag_scores[tg] += sim_sc * idf

        inferred_tags: List[str] = []
        if needs_tags and nb_tag_scores:
            inferred_tags = [tg for tg, _ in nb_tag_scores.most_common(4)]
            confidence = max(confidence, min(0.90, 0.62 + 0.04 * min(7, len(nbs))))

        entry_out: Dict[str, Any] = {
            "confidence": round(confidence, 3),
            "neighbor_anchors": rated_nb_count if needs_rating else len(nbs),
        }
        if needs_rating:
            fitted = fit_elo_newton_map(observations, prior_mean, prior_sigma=240.0) if observations else prior_mean
            if observations:
                entry_out["confidence"] = round(min(0.92, confidence + 0.05 * min(5, rated_nb_count)), 3)
            entry_out["estimated_rating"] = int(max(800, min(3500, round(fitted / 100.0) * 100)))
            entry_out["raw_elo"] = round(fitted, 1)
            unrated_fitted += 1
        if inferred_tags:
            entry_out["inferred_tags"] = inferred_tags
            untagged_inferred += 1

        if needs_rating or inferred_tags:
            output_probs[pid] = entry_out

    result = {
        "version": "elo_v2",
        "generated_at": int(time.time()),
        "global_regression": {"c0": round(c0, 2), "c1": round(c1, 2), "c2": round(c2, 2), "mae": global_mae},
        "count": len(output_probs),
        "unrated_fitted": unrated_fitted,
        "untagged_inferred": untagged_inferred,
        "problems": output_probs,
    }
    tmp = out_path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, out_path)
    return result


def main() -> None:
    ap = argparse.ArgumentParser(description="Fit Elo ratings & inferred tags for unrated CF problems")
    ap.add_argument("--problems", default="cf_problems_cache.json")
    ap.add_argument("--sim", default="cf_item_sim.json")
    ap.add_argument("--out", default="cf_estimated_meta.json")
    ap.add_argument("--min-solved", type=int, default=8)
    args = ap.parse_args()

    res = run_fit(args.problems, args.sim, args.out, args.min_solved)
    print(f"[fit_unrated_elo] fitted {res['count']} unrated problems -> {args.out} (global prior MAE={res['global_regression']['mae']})")
    for sample_id in ("1938F", "1938H", "1938C", "1938G"):
        if sample_id in res["problems"]:
            print(f"  sample {sample_id}: {res['problems'][sample_id]}")


if __name__ == "__main__":
    main()
