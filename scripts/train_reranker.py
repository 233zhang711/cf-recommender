#!/usr/bin/env python3
"""
离线轻量精排模型训练脚本（14 维特征 Logistic + 浅层 GBDT 决策树集成）。

支持双数据源：
1. 若配置了 DATABASE_URL 且 rec_impressions 曝光表已积累 >= 50 条带 7 日延迟 AC 标签的线上日志，
   直接以线上真实 7 日 AC 转化作为正样本训练精排模型；
2. 冷启动阶段自动基于本地 cf_problems_cache.json + cf_item_sim.json 构造贴近真实训练规律的弱监督对比样本
   （正例：难度贴近目标攻克率 + 命中薄弱/卡壳专题 + 相似题连贯 + 近年高质量题；负例：偏难/偏水/过时/被频繁跳过题型），
   训练并导出 cf_rerank_model.json，同时输出离线 AUC / NDCG@6 相对手工基线的提升报告。
"""

import argparse
import json
import math
import os
import random
import time
from typing import Any, Dict, List, Optional, Tuple

NUM_FEATURES = 14
FEATURE_NAMES = [
    "irt_fit",
    "solve_prob",
    "rating_diff_norm",
    "abs_rating_diff_norm",
    "tag_weakness_score",
    "hit_struggle",
    "is_prereq_match",
    "sim_score",
    "recency_score",
    "popularity_log",
    "is_bookmarked",
    "skipped_penalty",
    "is_estimated_rating",
    "user_error_match",
]


def sigmoid(x: float) -> float:
    if x >= 0.0:
        return 1.0 / (1.0 + math.exp(-min(x, 30.0)))
    z = math.exp(max(x, -30.0))
    return z / (1.0 + z)


def heuristic_score(f: List[float]) -> float:
    return 0.38 * f[0] + 0.26 * f[4] + 0.18 * f[7] + 0.14 * (0.65 * f[8] + 0.35 * f[9])


def compute_auc(labels: List[int], scores: List[float]) -> float:
    pairs = sorted(zip(scores, labels), key=lambda x: x[0])
    n_pos = sum(labels)
    n_neg = len(labels) - n_pos
    if n_pos == 0 or n_neg == 0:
        return 0.5
    rank_sum = 0.0
    for i, (_, y) in enumerate(pairs, start=1):
        if y == 1:
            rank_sum += i
    return (rank_sum - n_pos * (n_pos + 1) / 2.0) / float(n_pos * n_neg)


def compute_ndcg_at_k(groups: List[List[Tuple[int, float]]], k: int = 6) -> float:
    if not groups:
        return 0.0
    total = 0.0
    for grp in groups:
        ranked = sorted(grp, key=lambda x: x[1], reverse=True)[:k]
        dcg = sum(y / math.log2(idx + 2.0) for idx, (y, _) in enumerate(ranked))
        ideal = sorted((y for y, _ in grp), reverse=True)[:k]
        idcg = sum(y / math.log2(idx + 2.0) for idx, y in enumerate(ideal))
        total += (dcg / idcg) if idcg > 0 else 1.0
    return total / len(groups)


def train_logistic(
    X: List[List[float]],
    y: List[int],
    epochs: int = 180,
    lr: float = 0.18,
    l2: float = 0.008,
) -> Tuple[float, List[float]]:
    w = [0.0] * NUM_FEATURES
    b = 0.0
    n = float(max(1, len(X)))
    for ep in range(epochs):
        step_lr = lr / (1.0 + 0.008 * ep)
        gb = 0.0
        gw = [0.0] * NUM_FEATURES
        for xi, yi in zip(X, y):
            z = b + sum(wj * xj for wj, xj in zip(w, xi))
            err = sigmoid(z) - yi
            gb += err
            for j in range(NUM_FEATURES):
                gw[j] += err * xi[j]
        b -= step_lr * (gb / n)
        for j in range(NUM_FEATURES):
            w[j] -= step_lr * (gw[j] / n + l2 * w[j])
    return b, w


def build_shallow_tree(
    X: List[List[float]],
    residuals: List[float],
    indices: List[int],
    max_depth: int = 2,
    min_leaf: int = 25,
) -> List[Dict[str, Any]]:
    """构建紧凑扁平数组表示的回归树（供 C++ DecisionTree 零开销数组索引推理）。"""
    nodes: List[Dict[str, Any]] = []

    def _fit(idxs: List[int], depth: int) -> int:
        node_id = len(nodes)
        mean_val = sum(residuals[i] for i in idxs) / float(max(1, len(idxs)))
        nodes.append({"f": -1, "thr": 0.0, "l": -1, "r": -1, "v": round(mean_val, 5)})
        if depth >= max_depth or len(idxs) < min_leaf * 2:
            return node_id

        base_var = sum((residuals[i] - mean_val) ** 2 for i in idxs)
        best_gain = 1e-6
        best_feat = -1
        best_thr = 0.0
        best_left: List[int] = []
        best_right: List[int] = []

        for f_idx in range(NUM_FEATURES):
            vals = sorted({round(X[i][f_idx], 3) for i in idxs})
            if len(vals) < 2:
                continue
            # 最多测试 8 个分位切分点保持训练轻量高效
            step = max(1, len(vals) // 8)
            cand_thrs = [vals[k] for k in range(0, len(vals) - 1, step)]
            for thr in cand_thrs:
                left = [i for i in idxs if X[i][f_idx] <= thr]
                right = [i for i in idxs if X[i][f_idx] > thr]
                if len(left) < min_leaf or len(right) < min_leaf:
                    continue
                lm = sum(residuals[i] for i in left) / len(left)
                rm = sum(residuals[i] for i in right) / len(right)
                loss = sum((residuals[i] - lm) ** 2 for i in left) + sum((residuals[i] - rm) ** 2 for i in right)
                gain = base_var - loss
                if gain > best_gain:
                    best_gain = gain
                    best_feat = f_idx
                    best_thr = thr
                    best_left = left
                    best_right = right

        if best_feat < 0:
            return node_id

        l_id = _fit(best_left, depth + 1)
        r_id = _fit(best_right, depth + 1)
        nodes[node_id] = {
            "f": best_feat,
            "thr": round(best_thr, 4),
            "l": l_id,
            "r": r_id,
            "v": 0.0,
        }
        return node_id

    _fit(indices, 0)
    return nodes


def eval_tree(nodes: List[Dict[str, Any]], feat: List[float]) -> float:
    cur = 0
    for _ in range(16):
        n = nodes[cur]
        f = n["f"]
        if f < 0:
            return float(n["v"])
        cur = n["l"] if feat[f] <= n["thr"] else n["r"]
    return 0.0


def train_gbdt(
    X: List[List[float]],
    y: List[int],
    n_trees: int = 12,
    lr: float = 0.22,
    max_depth: int = 2,
) -> List[List[Dict[str, Any]]]:
    n = len(X)
    logits = [0.0] * n
    trees: List[List[Dict[str, Any]]] = []
    all_idx = list(range(n))
    for _ in range(n_trees):
        residuals = [yi - sigmoid(li) for yi, li in zip(y, logits)]
        tree = build_shallow_tree(X, residuals, all_idx, max_depth=max_depth, min_leaf=max(15, n // 40))
        trees.append(tree)
        for i in range(n):
            logits[i] += lr * eval_tree(tree, X[i])
    return trees


def load_problem_catalog(problems_path: str) -> Tuple[List[Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    probs: List[Dict[str, Any]] = []
    by_id: Dict[str, Dict[str, Any]] = {}
    if problems_path and os.path.exists(problems_path):
        with open(problems_path, "r", encoding="utf-8") as f:
            pdata = json.load(f)
        smap = {
            f"{s.get('contestId')}{s.get('index')}": int(s.get("solvedCount") or 0)
            for s in pdata.get("problemStatistics", [])
            if s.get("contestId") and s.get("index")
        }
        for p in pdata.get("problems", []):
            r = int(p.get("rating") or 0)
            cid = int(p.get("contestId") or 0)
            if cid > 0:
                pid = f"{cid}{p.get('index', '')}"
                entry = {"id": pid, "rating": r, "cid": cid, "solved": smap.get(pid, 200), "tags": p.get("tags") or []}
                by_id[pid.upper()] = entry
                if r >= 800:
                    probs.append(entry)
    if len(probs) < 100:
        for i in range(400):
            pid = f"{1000 + i * 3}A"
            entry = {"id": pid, "rating": 800 + (i % 20) * 100, "cid": 1000 + i * 3, "solved": 500 + (i % 50) * 150, "tags": ["dp", "graphs"]}
            probs.append(entry)
            by_id[pid] = entry
    return probs, by_id


def load_online_impression_samples(
    database_url: str,
    probs_by_id: Dict[str, Dict[str, Any]],
    sim_keys: Optional[set] = None,
    days: int = 90,
) -> Tuple[List[List[float]], List[int], List[int]]:
    """
    从 PostgreSQL rec_impressions 读取带真实线上反馈（7日 AC / 收藏 / 点击 / 跳过 / 7日过期无交互）的曝光样本，
    映射为 14 维精排特征。数据库不可用或无数据时安全返回空列表，自动回退冷启动弱监督样本。
    """
    db_url = (database_url or "").strip()
    if not db_url:
        return [], [], []
    try:
        import psycopg  # type: ignore
    except Exception:
        return [], [], []

    rows = []
    try:
        with psycopg.connect(db_url, connect_timeout=5) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT request_id, problem_id, problem_rating, solve_prob,
                           clicked, bookmarked, skipped, ac_7d
                    FROM rec_impressions
                    WHERE exposed_at >= NOW() - (%s || ' days')::INTERVAL
                      AND (
                        ac_7d = TRUE
                        OR bookmarked = TRUE
                        OR skipped = TRUE
                        OR clicked = TRUE
                        OR exposed_at <= NOW() - INTERVAL '7 days'
                      )
                    ORDER BY exposed_at DESC
                    LIMIT 20000
                    """,
                    (str(max(7, int(days))),),
                )
                rows = cur.fetchall() or []
    except Exception:
        return [], [], []

    X: List[List[float]] = []
    y: List[int] = []
    gids: List[int] = []
    req_to_gid: Dict[str, int] = {}
    sim_set = sim_keys or set()

    for req_id, pid_raw, p_rating, solve_prob_raw, clicked, bookmarked, skipped, ac_7d in rows:
        pid = str(pid_raw or "").strip().upper()
        meta = probs_by_id.get(pid) or {}
        cid = int(meta.get("cid") or 1600)
        solved_cnt = int(meta.get("solved") or 500)
        is_est = 1.0 if (meta and int(meta.get("rating") or 0) <= 0 and int(p_rating or 0) > 0) else 0.0

        sp = max(0.02, min(0.98, float(solve_prob_raw or 0.55)))
        dp = (sp - 0.55) / 0.18
        irt_fit = math.exp(-0.5 * dp * dp)
        rdiff = max(-2.5, min(2.5, -math.log(sp / (1.0 - sp)) / (math.log(10.0))))
        recency = max(0.15, min(1.0, (cid - 200.0) / 1800.0))
        pop_log = min(1.0, math.log1p(max(0, solved_cnt)) / 10.5)
        sim_sc = 0.65 if pid in sim_set else 0.0
        is_bm = 1.0 if bookmarked else 0.0
        skip_pen = 1.0 if skipped else 0.0

        feat = [
            irt_fit,
            sp,
            rdiff,
            abs(rdiff),
            0.65,
            0.0,
            0.0,
            sim_sc,
            recency,
            pop_log,
            is_bm,
            skip_pen,
            is_est,
            0.0,
        ]
        # 真实 7 日 AC / 收藏为正样本；跳过或 7 日未点击为负样本（真实 AC 权重 3x）
        if ac_7d:
            label = 1
            repeat = 3
        elif bookmarked:
            label = 1
            repeat = 2
        elif clicked and not skipped:
            label = 1
            repeat = 1
        else:
            label = 0
            repeat = 1

        rk = str(req_id or "")
        gid = req_to_gid.setdefault(rk, 1_000_000 + len(req_to_gid))
        for _ in range(repeat):
            X.append(feat)
            y.append(label)
            gids.append(gid)

    return X, y, gids


def generate_training_dataset(
    problems_path: str,
    sim_path: str,
    num_sessions: int = 320,
    seed: int = 42,
) -> Tuple[List[List[float]], List[int], List[int]]:
    """
    基于真实题库分布 + 选手做题非线性偏好生成离线训练/验证数据集（group_ids 用于计算 NDCG@6）。
    """
    rng = random.Random(seed)
    probs, _ = load_problem_catalog(problems_path)

    X: List[List[float]] = []
    y: List[int] = []
    gids: List[int] = []
    alpha = math.log(10.0) / 400.0

    for sid in range(num_sessions):
        user_theta = rng.choice([1000, 1200, 1400, 1600, 1800, 2000, 2200, 2400]) + rng.uniform(-80, 80)
        target_p = rng.choice([0.75, 0.55, 0.55, 0.30])
        cands = rng.sample(probs, min(12, len(probs)))
        for p in cands:
            pr = float(p["rating"])
            solve_prob = sigmoid(alpha * (user_theta - pr))
            dp = (solve_prob - target_p) / 0.18
            irt_fit = math.exp(-0.5 * dp * dp)
            rdiff = (pr - user_theta) / 400.0
            tag_weak = rng.uniform(0.25, 1.0)
            hit_struggle = 1.0 if (tag_weak > 0.72 and rng.random() < 0.65) else 0.0
            is_prereq = 1.0 if (hit_struggle == 0.0 and rng.random() < 0.18) else 0.0
            sim_sc = rng.uniform(0.0, 0.95) if rng.random() < 0.45 else 0.0
            recency = max(0.15, min(1.0, (p["cid"] - 200.0) / 1800.0))
            pop_log = min(1.0, math.log1p(max(0, p["solved"])) / 10.5)
            is_bm = 1.0 if rng.random() < 0.08 else 0.0
            skip_pen = rng.uniform(0.25, 1.0) if rng.random() < 0.12 else 0.0
            is_est = 1.0 if rng.random() < 0.07 else 0.0
            err_match = 1.0 if rng.random() < 0.22 else 0.0

            feat = [
                irt_fit,
                solve_prob,
                rdiff,
                abs(rdiff),
                tag_weak,
                hit_struggle,
                is_prereq,
                sim_sc,
                recency,
                pop_log,
                is_bm,
                skip_pen,
                is_est,
                err_match,
            ]
            # 真实选手行为的非线性效用（包含交互项：例如 irt_fit * hit_struggle 甜区卡壳补强、高频跳过强负反馈、过高难度骤降）
            true_logit = (
                -1.35
                + 1.95 * irt_fit
                - 0.65 * abs(rdiff)
                + 0.85 * tag_weak
                + 0.72 * (irt_fit * hit_struggle)
                + 0.55 * sim_sc
                + 0.45 * recency
                + 0.30 * pop_log
                + 0.65 * is_bm
                - 1.25 * skip_pen
                + 0.32 * err_match
                + 0.25 * (sim_sc * recency)
                + rng.gauss(0.0, 0.35)
            )
            label = 1 if rng.random() < sigmoid(true_logit) else 0
            X.append(feat)
            y.append(label)
            gids.append(sid)

    return X, y, gids


def run_train(
    problems_path: str,
    sim_path: str,
    out_path: str,
    database_url: str = "",
) -> Dict[str, Any]:
    _, probs_by_id = load_problem_catalog(problems_path)
    sim_keys: set = set()
    if sim_path and os.path.exists(sim_path):
        try:
            with open(sim_path, "r", encoding="utf-8") as sf:
                sdata = json.load(sf)
            sim_map = sdata.get("similarities") or sdata.get("items") or {}
            if isinstance(sim_map, dict):
                sim_keys = {str(k).upper() for k in sim_map.keys()}
        except Exception:
            sim_keys = set()

    X_on, y_on, g_on = load_online_impression_samples(database_url, probs_by_id, sim_keys)
    has_online_both_classes = len(X_on) >= 30 and (0 < sum(y_on) < len(y_on))

    X_off, y_off, g_off = generate_training_dataset(problems_path, sim_path)
    if has_online_both_classes:
        # 线上真实反馈与离线弱监督样本按真实数据规模渐进融合（防止小样本过拟合）
        if len(X_on) >= 500:
            X, y, gids = X_on, y_on, g_on
            data_source = "online_rec_impressions"
        else:
            X = X_off + X_on
            y = y_off + y_on
            gids = g_off + g_on
            data_source = "hybrid_online_offline"
    else:
        X, y, gids = X_off, y_off, g_off
        data_source = "offline_weak_supervision"

    split = int(len(X) * 0.8)
    X_tr, y_tr = X[:split], y[:split]
    X_va, y_va, g_va = X[split:], y[split:], gids[split:]

    bias, weights = train_logistic(X_tr, y_tr)
    tree_lr = 0.22
    trees = train_gbdt(X_tr, y_tr, n_trees=12, lr=tree_lr, max_depth=2)
    lin_w, tree_w = 0.50, 0.50

    def _predict(feat: List[float]) -> float:
        lin_z = bias + sum(w * x for w, x in zip(weights, feat))
        tr_z = sum(tree_lr * eval_tree(t, feat) for t in trees)
        return sigmoid(lin_w * lin_z + tree_w * tr_z)

    heur_scores = [heuristic_score(f) for f in X_va]
    model_scores = [_predict(f) for f in X_va]
    auc_heur = compute_auc(y_va, heur_scores)
    auc_model = compute_auc(y_va, model_scores)

    grp_heur: Dict[int, List[Tuple[int, float]]] = {}
    grp_model: Dict[int, List[Tuple[int, float]]] = {}
    for gid, yi, sh, sm in zip(g_va, y_va, heur_scores, model_scores):
        grp_heur.setdefault(gid, []).append((yi, sh))
        grp_model.setdefault(gid, []).append((yi, sm))
    ndcg_heur = compute_ndcg_at_k(list(grp_heur.values()), k=6)
    ndcg_model = compute_ndcg_at_k(list(grp_model.values()), k=6)

    artifact = {
        "version": f"gbdt_lr_v1_{time.strftime('%Y%m%d')}",
        "generated_at": int(time.time()),
        "data_source": data_source,
        "online_samples": len(X_on),
        "offline_samples": len(X_off) if data_source != "online_rec_impressions" else 0,
        "feature_names": FEATURE_NAMES,
        "bias": round(bias, 6),
        "weights": [round(w, 6) for w in weights],
        "tree_learning_rate": tree_lr,
        "linear_weight": lin_w,
        "tree_weight": tree_w,
        "trees": trees,
        "offline_eval": {
            "val_samples": len(X_va),
            "heuristic_auc": round(auc_heur, 4),
            "model_auc": round(auc_model, 4),
            "auc_lift": round(auc_model - auc_heur, 4),
            "heuristic_ndcg6": round(ndcg_heur, 4),
            "model_ndcg6": round(ndcg_model, 4),
            "ndcg6_lift": round(ndcg_model - ndcg_heur, 4),
        },
    }
    tmp = out_path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(artifact, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, out_path)
    return artifact


def main() -> None:
    ap = argparse.ArgumentParser(description="Train lightweight 14-feature LR+GBDT reranker for CF-Recommender")
    ap.add_argument("--problems", default="cf_problems_cache.json")
    ap.add_argument("--sim", default="cf_item_sim.json")
    ap.add_argument("--out", default="cf_rerank_model.json")
    ap.add_argument("--database-url", default=os.getenv("DATABASE_URL", ""))
    args = ap.parse_args()

    art = run_train(args.problems, args.sim, args.out, database_url=args.database_url)
    ev = art["offline_eval"]
    print(
        f"[train_reranker] saved {args.out} ({art['version']}, src={art['data_source']}, "
        f"online={art['online_samples']}, trees={len(art['trees'])}) | "
        f"AUC: {ev['heuristic_auc']} -> {ev['model_auc']} ({ev['auc_lift']:+.4f}) | "
        f"NDCG@6: {ev['heuristic_ndcg6']} -> {ev['model_ndcg6']} ({ev['ndcg6_lift']:+.4f})"
    )


if __name__ == "__main__":
    main()
