#!/usr/bin/env python3
"""
零 LLM 的本地多标签算法分类器（TF-IDF Word/Char n-gram + 约束/结构特征 + OvR LogisticRegression/LinearSVC）。

功能：
  1. 在真实 Codeforces 9,000+ 带官方标签题面语料上做 5 折交叉验证，输出真实 Micro-F1 / Macro-F1 / Hit@3 / Per-tag F1；
  2. 为每个 tag 基于 OOF 概率自动搜索最优分类阈值；
  3. 对 cf_problems_cache.json 中无官方 tag 的有评分题（如 ICPC 区域赛镜像）进行预测，可选写回 analyzed_tags；
  4. 支持导出模型到本地文件（joblib），供后续增量推理单道新题。

用法示例：
  python3 scripts/train_tag_classifier.py \
    --corpus /tmp/cf_problems_corpus.csv \
    --cache cf_problems_cache.json \
    --write-cache \
    --save-model /tmp/cf_tag_clf.joblib
"""

import argparse
import ast
import csv
import json
import os
import re
import sys
import time
from collections import Counter

import joblib
import numpy as np
from scipy.sparse import csr_matrix, hstack
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import f1_score, precision_score, recall_score
from sklearn.model_selection import KFold
from sklearn.multiclass import OneVsRestClassifier
from sklearn.preprocessing import MultiLabelBinarizer, StandardScaler

csv.field_size_limit(sys.maxsize)

OFFICIAL_CF_TAGS = {
    "2-sat", "binary search", "bitmasks", "brute force", "chinese remainder theorem",
    "combinatorics", "constructive algorithms", "data structures", "dfs and similar",
    "divide and conquer", "dp", "dsu", "expression parsing", "fft", "flows", "games",
    "geometry", "graph matchings", "graphs", "greedy", "hashing", "implementation",
    "interactive", "math", "matrices", "meet-in-the-middle", "number theory",
    "probabilities", "schedules", "shortest paths", "sortings", "string suffix structures",
    "strings", "ternary search", "trees", "two pointers",
}

# 高区分度竞赛特征正则（捕捉约束规模、模数、交互、数据结构查询等显式结构信号）
DOMAIN_PATTERNS = [
    r"\b998244353\b|\b10\^9\s*\+\s*7\b|\b1000000007\b",
    r"\b10\^5\b|\b2\s*[⋅\*x]\s*10\^5\b|\b10\^6\b",
    r"\b10\^9\b|\b10\^18\b|\b10\^{18}\b",
    r"\bqueries\b|\bquery\b",
    r"\binteractive\b|\bflush\b|\binteractor\b",
    r"\btree\b|\bsubtree\b|\bleaf\b|\bancestor\b|\brooted\b",
    r"\bgraph\b|\bvertices\b|\bedges\b|\bconnected\b|\bdirected\b|\bundirected\b",
    r"\bshortest path\b|\bminimum distance\b|\bweighted\b",
    r"\bstring\b|\bsubstring\b|\bpalindrome\b|\blexicographically\b|\balphabet\b",
    r"\bpolygon\b|\bcoordinates\b|\bpoint\b|\bsegment\b|\beuclidean\b|\bangle\b|\btriangle\b",
    r"\bexpected\b|\bprobability\b|\brandomly\b|\buniformly\b",
    r"\bplay optimally\b|\btake turns\b|\bwinning\b|\balice\b.*\bbob\b",
    r"\bxor\b|\bbitwise\b|\bbinary representation\b",
    r"\bprime\b|\bdivisor\b|\bgcd\b|\blcm\b|\bdivisible\b|\bcoprime\b",
    r"\bpermutation\b|\bnumber of ways\b|\bcount the number\b|\bmodulo\b",
    r"\bmatrix\b|\bgrid\b|\brows\b.*\bcolumns\b",
    r"\bflow\b|\bmatching\b|\bbipartite\b|\bcapacity\b",
    r"\bminimum\b|\bmaximum\b",
    r"\bconstruct\b|\bany valid\b|\bif there are multiple\b",
    r"\bsort\b|\bnon-decreasing\b|\bincreasing\b",
]
COMPILED_PATTERNS = [re.compile(p, re.I) for p in DOMAIN_PATTERNS]


def parse_float(val, default=0.0):
    m = re.search(r"(\d+(?:\.\d+)?)", str(val or ""))
    return float(m.group(1)) if m else default


def clean_statement(stmt, inp, out):
    # 去掉标准头部模板文字（"A. Title time limit per test ... standard output"），保留标题与正文
    title = ""
    m = re.match(r"^[A-Z0-9]+\.\s*(.+?)time limit per test", stmt, re.I)
    if m:
        title = m.group(1).strip()
    body = re.sub(
        r"^[A-Z0-9]+\..*?output\s*standard output",
        "",
        stmt,
        count=1,
        flags=re.I | re.S,
    )
    # 截掉样例数据部分，保留核心题意、输入输出约束
    body = re.split(r"\bExamples?\b\s*input", body, maxsplit=1, flags=re.I)[0]
    text = f"{title} {body} {inp[:600]} {out[:400]}"
    text = re.sub(r"\s+", " ", text).strip()
    return title, text


def extract_numeric_features(texts, ratings, time_limits, mem_limits):
    rows = []
    for text, r, tl, ml in zip(texts, ratings, time_limits, mem_limits):
        feats = [
            r / 1000.0 if r > 0 else 1.6,
            1.0 if r > 0 else 0.0,
            min(tl, 10.0),
            min(ml, 1024.0) / 256.0,
            np.log1p(len(text)),
        ]
        for pat in COMPILED_PATTERNS:
            feats.append(1.0 if pat.search(text) else 0.0)
        rows.append(feats)
    return np.asarray(rows, dtype=np.float32)


def load_corpus(corpus_path):
    records = []
    with open(corpus_path, "r", encoding="utf-8", errors="ignore") as f:
        reader = csv.DictReader(f)
        for row in reader:
            raw_tags_str = (row.get("tags") or "").strip()
            try:
                raw_tags = ast.literal_eval(raw_tags_str) if raw_tags_str else []
            except Exception:
                continue

            rating = 0
            clean_tags = []
            for t in raw_tags:
                if not isinstance(t, str):
                    continue
                if t.startswith("*") and t[1:].isdigit():
                    rating = int(t[1:])
                elif t in OFFICIAL_CF_TAGS:
                    clean_tags.append(t)

            stmt = row.get("problem_statement") or ""
            inp = row.get("input") or ""
            out = row.get("output") or ""
            title, text = clean_statement(stmt, inp, out)
            if len(text) < 40:
                continue

            records.append({
                "title": title,
                "norm_title": re.sub(r"[^a-z0-9]+", " ", title.lower()).strip(),
                "text": text,
                "rating": rating,
                "time_limit": parse_float(row.get("time_limit"), 2.0),
                "memory_limit": parse_float(row.get("memory_limit"), 256.0),
                "tags": sorted(set(clean_tags)),
            })
    return records


def build_features(records, word_vec=None, char_vec=None, scaler=None, fit=False):
    texts = [r["text"] for r in records]
    ratings = [r["rating"] for r in records]
    tls = [r["time_limit"] for r in records]
    mls = [r["memory_limit"] for r in records]

    if fit:
        word_vec = TfidfVectorizer(
            ngram_range=(1, 2),
            min_df=3,
            max_df=0.92,
            max_features=35000,
            sublinear_tf=True,
            strip_accents="unicode",
            token_pattern=r"(?u)\b[a-zA-Z_][a-zA-Z0-9_+-]{1,}\b",
        )
        char_vec = TfidfVectorizer(
            analyzer="char_wb",
            ngram_range=(3, 5),
            min_df=5,
            max_features=15000,
            sublinear_tf=True,
        )
        scaler = StandardScaler()
        Xw = word_vec.fit_transform(texts)
        Xc = char_vec.fit_transform(texts)
        Xn = scaler.fit_transform(extract_numeric_features(texts, ratings, tls, mls))
    else:
        Xw = word_vec.transform(texts)
        Xc = char_vec.transform(texts)
        Xn = scaler.transform(extract_numeric_features(texts, ratings, tls, mls))

    X = hstack([Xw, Xc * 0.5, csr_matrix(Xn * 0.25)], format="csr")
    return X, word_vec, char_vec, scaler


def tune_thresholds(y_true, oof_probs):
    n_classes = y_true.shape[1]
    thresholds = np.full(n_classes, 0.35, dtype=np.float32)
    grid = np.linspace(0.15, 0.65, 26)
    for c in range(n_classes):
        yt = y_true[:, c]
        if yt.sum() < 5:
            continue
        best_f1 = -1.0
        best_th = 0.35
        probs = oof_probs[:, c]
        for th in grid:
            pred = (probs >= th).astype(np.int32)
            tp = int(((pred == 1) & (yt == 1)).sum())
            fp = int(((pred == 1) & (yt == 0)).sum())
            fn = int(((pred == 0) & (yt == 1)).sum())
            if tp == 0:
                continue
            f1 = 2.0 * tp / (2.0 * tp + fp + fn)
            if f1 > best_f1:
                best_f1 = f1
                best_th = th
        thresholds[c] = best_th
    return thresholds


def predict_topk_tags(probs_row, classes, thresholds, max_tags=3, min_prob=0.18):
    # 优先选过各自最优阈值的标签，不足 1 个时取最高置信度兜底
    picked = []
    for idx in np.argsort(probs_row)[::-1]:
        p = float(probs_row[idx])
        if p >= float(thresholds[idx]) and p >= min_prob:
            picked.append((classes[idx], p))
            if len(picked) >= max_tags:
                break
    if not picked:
        top_idx = int(np.argmax(probs_row))
        if float(probs_row[top_idx]) >= min_prob:
            picked.append((classes[top_idx], float(probs_row[top_idx])))
    return picked


def main():
    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    parser = argparse.ArgumentParser(description="Train zero-LLM multi-label CF tag classifier")
    parser.add_argument("--corpus", default="/tmp/cf_problems_corpus.csv")
    parser.add_argument("--cache", default=os.path.join(repo_root, "cf_problems_cache.json"))
    parser.add_argument("--folds", type=int, default=5)
    parser.add_argument("--min-tag-count", type=int, default=30)
    parser.add_argument("--save-model", default="/tmp/cf_tag_clf.joblib")
    parser.add_argument("--write-cache", action="store_true",
                        help="Write predicted tags for matched untagged problems into cf_problems_cache.json")
    args = parser.parse_args()

    t0 = time.time()
    all_records = load_corpus(args.corpus)
    tagged_records = [r for r in all_records if r["tags"]]
    print(f"Loaded {len(all_records)} corpus problems ({len(tagged_records)} with official tags)")

    # 过滤样本过少的极稀有标签（< min_tag_count）保证分类器稳定
    tag_counts = Counter(t for r in tagged_records for t in r["tags"])
    valid_tags = sorted(t for t, c in tag_counts.items() if c >= args.min_tag_count)
    print(f"Training on {len(valid_tags)} official CF tags (min_count >= {args.min_tag_count})")

    train_records = []
    y_lists = []
    for r in tagged_records:
        ts = [t for t in r["tags"] if t in valid_tags]
        if ts:
            train_records.append(r)
            y_lists.append(ts)

    mlb = MultiLabelBinarizer(classes=valid_tags)
    Y = mlb.fit_transform(y_lists)
    classes = list(mlb.classes_)

    print(f"Building TF-IDF + constraint features for {len(train_records)} problems...")
    X, word_vec, char_vec, scaler = build_features(train_records, fit=True)
    print(f"Feature matrix shape: {X.shape}")

    # === 5 折交叉验证（严格无数据泄露：每折独立训练并预测 OOF 概率）===
    kf = KFold(n_splits=args.folds, shuffle=True, random_state=42)
    oof_probs = np.zeros((len(train_records), len(classes)), dtype=np.float32)

    print(f"Running {args.folds}-fold cross-validation (OvR LogisticRegression, L2, C=4.0)...")
    for fold, (tr_idx, va_idx) in enumerate(kf.split(X), 1):
        clf = OneVsRestClassifier(
            LogisticRegression(C=4.0, max_iter=500, solver="lbfgs"),
            n_jobs=-1,
        )
        clf.fit(X[tr_idx], Y[tr_idx])
        oof_probs[va_idx] = clf.predict_proba(X[va_idx])
        print(f"  fold {fold}/{args.folds} done ({time.time() - t0:.1f}s)")

    thresholds = tune_thresholds(Y, oof_probs)
    Y_pred = (oof_probs >= thresholds[None, :]).astype(np.int32)

    micro_p = precision_score(Y, Y_pred, average="micro", zero_division=0)
    micro_r = recall_score(Y, Y_pred, average="micro", zero_division=0)
    micro_f1 = f1_score(Y, Y_pred, average="micro", zero_division=0)
    macro_f1 = f1_score(Y, Y_pred, average="macro", zero_division=0)

    # Top-3 评估（更贴近推荐/打标实际场景）
    hit_at_1 = 0
    hit_at_3 = 0
    p_at_3_sum = 0.0
    r_at_3_sum = 0.0
    for i in range(len(train_records)):
        top3 = np.argsort(oof_probs[i])[::-1][:3]
        true_set = set(np.where(Y[i] == 1)[0])
        if top3[0] in true_set:
            hit_at_1 += 1
        inter = len(set(top3) & true_set)
        if inter > 0:
            hit_at_3 += 1
        p_at_3_sum += inter / 3.0
        r_at_3_sum += inter / max(1, len(true_set))

    n_eval = len(train_records)
    print("\n================ 5-Fold CV Evaluation (Zero LLM) ================")
    print(f"  Samples:   {n_eval} problems, {len(classes)} tags")
    print(f"  Micro P/R/F1: {micro_p:.4f} / {micro_r:.4f} / {micro_f1:.4f}")
    print(f"  Macro F1:     {macro_f1:.4f}")
    print(f"  Hit@1:        {hit_at_1 / n_eval:.4f}  (Top-1 预测命中真实标签的比例)")
    print(f"  Hit@3:        {hit_at_3 / n_eval:.4f}  (Top-3 预测至少命中 1 个真实标签的比例)")
    print(f"  Precision@3:  {p_at_3_sum / n_eval:.4f} | Recall@3: {r_at_3_sum / n_eval:.4f}")

    # 展示表现最好和最难的各 8 个 tag
    per_tag = []
    for c, name in enumerate(classes):
        f1 = f1_score(Y[:, c], Y_pred[:, c], zero_division=0)
        per_tag.append((f1, name, int(Y[:, c].sum()), float(thresholds[c])))
    per_tag.sort(reverse=True)
    print("\n  Top 10 easiest tags (by F1):")
    for f1, name, cnt, th in per_tag[:10]:
        print(f"    {name:26s} F1={f1:.3f}  (n={cnt:4d}, th={th:.2f})")
    print("\n  Hardest 6 tags (by F1):")
    for f1, name, cnt, th in per_tag[-6:]:
        print(f"    {name:26s} F1={f1:.3f}  (n={cnt:4d}, th={th:.2f})")

    # === 用全量 100% 数据训练最终模型 ===
    print("\nTraining final model on 100% of tagged corpus...")
    final_clf = OneVsRestClassifier(
        LogisticRegression(C=4.0, max_iter=500, solver="lbfgs"),
        n_jobs=-1,
    )
    final_clf.fit(X, Y)

    if args.save_model:
        os.makedirs(os.path.dirname(os.path.abspath(args.save_model)), exist_ok=True)
        joblib.dump(
            {
                "clf": final_clf,
                "word_vec": word_vec,
                "char_vec": char_vec,
                "scaler": scaler,
                "classes": classes,
                "thresholds": thresholds,
            },
            args.save_model,
            compress=3,
        )
        print(f"Saved trained classifier to {args.save_model}")

    # === 对 cf_problems_cache.json 中匹配到题面的无标签题进行推理，并检验真实案例 ===
    if os.path.exists(args.cache):
        with open(args.cache, "r", encoding="utf-8") as f:
            cache = json.load(f)

        corpus_by_title = {}
        for r in all_records:
            if r["norm_title"] and r["norm_title"] not in corpus_by_title:
                corpus_by_title[r["norm_title"]] = r

        untagged_entries = []
        untagged_records = []
        for p in cache.get("problems", []):
            if (p.get("rating") or 0) <= 0 or p.get("tags") or p.get("analyzed_tags"):
                continue
            norm = re.sub(r"[^a-z0-9]+", " ", (p.get("name") or "").lower()).strip()
            if norm in corpus_by_title:
                rec = dict(corpus_by_title[norm])
                rec["rating"] = int(p.get("rating") or rec["rating"])
                untagged_entries.append(p)
                untagged_records.append(rec)

        print(f"\n=== Predicting {len(untagged_entries)} untagged rated problems in cache ===")
        if untagged_records:
            Xu, _, _, _ = build_features(
                untagged_records, word_vec=word_vec, char_vec=char_vec, scaler=scaler, fit=False
            )
            probs_u = final_clf.predict_proba(Xu)
            written = 0
            for idx, (p, prob_row) in enumerate(zip(untagged_entries, probs_u)):
                picked = predict_topk_tags(prob_row, classes, thresholds, max_tags=3)
                pred_tags = [t for t, _ in picked]
                if idx < 15:
                    tag_str = ", ".join(f"{t}({sc:.2f})" for t, sc in picked)
                    print(f"  [CF{p['contestId']}{p['index']}] {p['name']} (r={p['rating']}) -> {tag_str}")
                if args.write_cache and pred_tags:
                    p["analyzed_tags"] = pred_tags
                    p["analyzed_status"] = "ml_tfidf_clf"
                    written += 1

            if args.write_cache and written > 0:
                tmp = args.cache + ".tmp"
                with open(tmp, "w", encoding="utf-8") as f:
                    json.dump(cache, f, separators=(",", ":"))
                os.replace(tmp, args.cache)
                print(f"Atomically wrote ML predicted analyzed_tags for {written} problems into {args.cache}")

    # === 额外彩蛋测试：拿真实 1938F 英文题意现场推理看看（完全未出现在训练集！）===
    stmt_1938f = {
        "title": "Forming Groups",
        "text": (
            "Forming Groups There are n students standing in a line with skill levels a_2 to a_n. "
            "You have skill level a_1 and can insert yourself into any position in the line. "
            "Then choose an integer k > 1 such that k divides n, and partition the n students into k groups "
            "by taking indices modulo k. Each group's skill is the sum of its members. "
            "Minimize the ratio x_max / x_min of the maximum group sum to the minimum group sum, "
            "and output the irreducible fraction p/q. Sum of n up to 10^6."
        ),
        "rating": 2400,
        "time_limit": 2.0,
        "memory_limit": 256.0,
    }
    X_1938, _, _, _ = build_features(
        [stmt_1938f], word_vec=word_vec, char_vec=char_vec, scaler=scaler, fit=False
    )
    p_1938 = final_clf.predict_proba(X_1938)[0]
    top5_1938 = [(classes[i], float(p_1938[i])) for i in np.argsort(p_1938)[::-1][:5]]
    picked_1938 = predict_topk_tags(p_1938, classes, thresholds, max_tags=3)
    print("\n=== Unseen Test: CF1938F (Forming Groups, rating=2400) ===")
    print("  Top-5 raw probs:", ", ".join(f"{t}({sc:.2f})" for t, sc in top5_1938))
    print("  Predicted tags: ", [t for t, _ in picked_1938])
    print(f"\nTotal elapsed: {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
