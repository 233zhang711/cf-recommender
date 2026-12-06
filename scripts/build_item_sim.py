#!/usr/bin/env python3
"""
离线相似题倒排表生成脚本（支持 Item-CF 协同过滤 + 零用户数据内容相似 + 混合融合）。

输出格式 (cf_item_sim.json):
{
  "version": 1,
  "mode": "content" | "itemcf" | "hybrid",
  "generated_at": 1733500000,
  "similarities": {
    "1900C": [["1899D", 0.86], ["1881E", 0.81], ...]
  }
}

用法示例:
  1. 零用户数据（基于标签 + analyzed_tags + 难度核 + 时效性），秒级生成全量题库相似表:
     python3 scripts/build_item_sim.py --mode content

  2. 基于本地提交记录 JSONL 跑 Item-CF（每行 {"handle": "...", "problem_id": "1900C", "verdict": "OK", "attempts": 1}）:
     python3 scripts/build_item_sim.py --mode itemcf --submissions data/submissions.jsonl

  3. 混合模式（Item-CF 为主 + 内容相似补齐长尾题）:
     python3 scripts/build_item_sim.py --mode hybrid --submissions data/submissions.jsonl

  4. 从 Codeforces 公开 API 分层抽样活跃用户并采集提交记录:
     python3 scripts/build_item_sim.py --fetch-cf-users 2000 --submissions data/submissions.jsonl --mode hybrid
"""

import argparse
import heapq
import json
import math
import os
import random
import time
import urllib.request
from collections import defaultdict


def load_problems(cache_path):
    with open(cache_path, "r", encoding="utf-8") as f:
        data = json.load(f)

    solved_map = {}
    for stat in data.get("problemStatistics", []):
        cid = stat.get("contestId")
        idx = stat.get("index")
        if cid is not None and idx is not None:
            solved_map[f"{cid}{idx}"] = int(stat.get("solvedCount", 0))

    problems = {}
    for p in data.get("problems", []):
        cid = p.get("contestId")
        idx = p.get("index")
        if cid is None or idx is None:
            continue
        pid = f"{cid}{idx}"
        tags = list(p.get("tags", []))
        analyzed_tags = list(p.get("analyzed_tags", []))
        rating = int(p.get("rating", 0) or 0)
        problems[pid] = {
            "id": pid,
            "contestId": int(cid),
            "index": idx,
            "rating": rating,
            "solved": solved_map.get(pid, 0),
            "tags": tags,
            "analyzed_tags": analyzed_tags,
        }
    return problems


def fetch_json(url, timeout=15):
    req = urllib.request.Request(url, headers={"User-Agent": "cf-like-offline-builder/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def fetch_cf_submissions(num_users, out_jsonl, delay_sec=2.1):
    """从 Codeforces API 按 Rating 分层抽样活跃用户，采集提交记录写入 JSONL。"""
    print(f"[CF Fetch] Fetching active rated user list...")
    rated = fetch_json("https://codeforces.com/api/user.ratedList?activeOnly=true")
    if rated.get("status") != "OK":
        raise RuntimeError(f"CF API returned non-OK: {rated}")

    buckets = defaultdict(list)
    for u in rated.get("result", []):
        r = int(u.get("rating", 0) or 0)
        handle = u.get("handle")
        if not handle or r < 800:
            continue
        if r < 1200:
            buckets["800-1199"].append(handle)
        elif r < 1500:
            buckets["1200-1499"].append(handle)
        elif r < 1800:
            buckets["1500-1799"].append(handle)
        elif r < 2100:
            buckets["1800-2099"].append(handle)
        else:
            buckets["2100+"].append(handle)

    per_bucket = max(1, num_users // max(1, len(buckets)))
    sampled = []
    rng = random.Random(42)
    for bname, handles in sorted(buckets.items()):
        k = min(per_bucket, len(handles))
        chosen = rng.sample(handles, k)
        sampled.extend(chosen)
        print(f"  bucket {bname}: sampled {k}/{len(handles)} users")

    os.makedirs(os.path.dirname(os.path.abspath(out_jsonl)), exist_ok=True)
    with open(out_jsonl, "w", encoding="utf-8") as fout:
        for i, handle in enumerate(sampled, 1):
            try:
                url = f"https://codeforces.com/api/user.status?handle={handle}&from=1&count=1000"
                res = fetch_json(url)
                if res.get("status") != "OK":
                    continue
                attempts = defaultdict(int)
                ac_set = set()
                for sub in res.get("result", []):
                    prob = sub.get("problem", {})
                    cid = prob.get("contestId")
                    idx = prob.get("index")
                    if cid is None or idx is None:
                        continue
                    pid = f"{cid}{idx}"
                    attempts[pid] += 1
                    if sub.get("verdict") == "OK":
                        ac_set.add(pid)
                for pid in ac_set:
                    rec = {"handle": handle, "problem_id": pid, "verdict": "OK", "attempts": attempts[pid]}
                    fout.write(json.dumps(rec) + "\n")
                if i % 20 == 0 or i == len(sampled):
                    print(f"  fetched {i}/{len(sampled)} users")
            except Exception as e:
                print(f"  [warn] failed handle={handle}: {e}")
            time.sleep(delay_sec)


def build_content_similarity(problems, top_k=20):
    """
    零用户数据内容相似算法：
    - 使用官方 tags (权重 1.0) + analyzed_tags (权重 0.7) 的 TF-IDF 向量
    - 同难度窗口 (|rating_a - rating_b| <= 300) 内计算加权余弦相似度 * 难度高斯核
    - 过滤 *special 和未评分题目作为被推荐目标，提升推荐质量
    """
    rated_pids = [
        pid for pid, p in problems.items()
        if p["rating"] > 0 and "*special" not in p["tags"] and (p["tags"] or p["analyzed_tags"])
    ]
    print(f"[ContentSim] Indexing {len(rated_pids)} rated non-special problems...")

    # 1. 计算每个 tag 的 IDF
    doc_freq = defaultdict(int)
    prob_tag_weights = {}
    for pid in rated_pids:
        p = problems[pid]
        tw = {}
        for t in p["tags"]:
            tw[t] = 1.0
        for t in p["analyzed_tags"]:
            if t not in tw:
                tw[t] = 0.7
        prob_tag_weights[pid] = tw
        for t in tw:
            doc_freq[t] += 1

    n_docs = len(rated_pids)
    idf = {t: math.log((n_docs + 1.0) / (df + 1.0)) + 1.0 for t, df in doc_freq.items()}

    # 2. 构造归一化 TF-IDF 向量，并按 rating 分桶加速近邻检索
    norm_vecs = {}
    rating_buckets = defaultdict(list)
    for pid in rated_pids:
        vec = {t: w * idf[t] for t, w in prob_tag_weights[pid].items()}
        norm = math.sqrt(sum(v * v for v in vec.values()))
        if norm <= 0:
            continue
        norm_vecs[pid] = {t: v / norm for t, v in vec.items()}
        rating_buckets[problems[pid]["rating"]].append(pid)

    # 3. 对每道题仅在 rating ± 300 范围内检索 Top-K 相似题
    similarities = {}
    all_ratings = sorted(rating_buckets.keys())
    rating_to_neighbors = {}
    for r in all_ratings:
        pool = []
        for nr in range(r - 300, r + 301, 100):
            if nr in rating_buckets:
                pool.extend(rating_buckets[nr])
        rating_to_neighbors[r] = pool

    # 预计算每道题的倒排 tag -> [pid]（按 rating 分组）加速点积
    tag_rating_index = defaultdict(lambda: defaultdict(list))
    for pid, vec in norm_vecs.items():
        r = problems[pid]["rating"]
        for t, w in vec.items():
            tag_rating_index[t][r].append((pid, w))

    for pid, vec in norm_vecs.items():
        p = problems[pid]
        r = p["rating"]
        cid = p["contestId"]

        dots = defaultdict(float)
        for t, w in vec.items():
            by_r = tag_rating_index[t]
            for nr in range(r - 300, r + 301, 100):
                if nr not in by_r:
                    continue
                for other_pid, ow in by_r[nr]:
                    if other_pid != pid:
                        dots[other_pid] += w * ow

        if not dots:
            continue

        top_items = []
        for other_pid, cos_sim in dots.items():
            op = problems[other_pid]
            if op["contestId"] == cid:
                continue  # 跳过同场次题目
            # 难度高斯核：相差 0 -> 1.0, 相差 100 -> 0.88, 相差 200 -> 0.61, 相差 300 -> 0.32
            dr = (op["rating"] - r) / 200.0
            diff_kernel = math.exp(-0.5 * dr * dr)
            # 轻度偏好较新且质量较高的题目
            recency = 0.85 + 0.15 * min(1.0, op["contestId"] / 2000.0)
            score = cos_sim * diff_kernel * recency
            if len(top_items) < top_k:
                heapq.heappush(top_items, (score, other_pid))
            elif score > top_items[0][0]:
                heapq.heapreplace(top_items, (score, other_pid))

        top_items.sort(key=lambda x: x[0], reverse=True)
        similarities[pid] = [[opid, round(sc, 4)] for sc, opid in top_items]

    print(f"[ContentSim] Built top-{top_k} similarities for {len(similarities)} problems")
    return similarities


def build_itemcf_similarity(submissions_jsonl, problems, top_k=20, min_cooccur=3):
    """
    基于用户提交记录的 Item-CF 协同过滤（带 IUF 活跃用户惩罚 + 热门度归一化）：
    隐式反馈权重：一次 AC = 2.0，多次尝试后 AC = 1.0
    """
    user_items = defaultdict(dict)
    with open(submissions_jsonl, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            if rec.get("verdict") != "OK":
                continue
            handle = rec.get("handle")
            pid = rec.get("problem_id")
            if not handle or not pid or pid not in problems:
                continue
            attempts = int(rec.get("attempts", 1) or 1)
            weight = 2.0 if attempts <= 1 else 1.0
            prev = user_items[handle].get(pid, 0.0)
            if weight > prev:
                user_items[handle][pid] = weight

    print(f"[ItemCF] Loaded {len(user_items)} users from {submissions_jsonl}")
    item_norm = defaultdict(float)
    cooccur = defaultdict(lambda: defaultdict(float))
    cooccur_cnt = defaultdict(lambda: defaultdict(int))

    for handle, items in user_items.items():
        n = len(items)
        if n < 2:
            continue
        # IUF (Inverse User Frequency): 刷题狂魔对单对题目的共现贡献做对数衰减
        iuf = 1.0 / math.log1p(n)
        item_list = list(items.items())
        for pid, w in item_list:
            item_norm[pid] += (w * w)
        for i in range(n):
            pi, wi = item_list[i]
            for j in range(i + 1, n):
                pj, wj = item_list[j]
                val = wi * wj * iuf
                cooccur[pi][pj] += val
                cooccur[pj][pi] += val
                cooccur_cnt[pi][pj] += 1
                cooccur_cnt[pj][pi] += 1

    similarities = {}
    for pi, neighbors in cooccur.items():
        denom_i = math.sqrt(item_norm[pi])
        if denom_i <= 0:
            continue
        top_items = []
        for pj, num in neighbors.items():
            if cooccur_cnt[pi][pj] < min_cooccur:
                continue
            if "*special" in problems[pj]["tags"] or problems[pj]["rating"] <= 0:
                continue
            denom_j = math.sqrt(item_norm[pj])
            if denom_j <= 0:
                continue
            sim = num / (denom_i * denom_j)
            if len(top_items) < top_k:
                heapq.heappush(top_items, (sim, pj))
            elif sim > top_items[0][0]:
                heapq.heapreplace(top_items, (sim, pj))

        if top_items:
            top_items.sort(key=lambda x: x[0], reverse=True)
            similarities[pi] = [[pj, round(sc, 4)] for sc, pj in top_items]

    print(f"[ItemCF] Built top-{top_k} collaborative similarities for {len(similarities)} problems")
    return similarities


def merge_hybrid(itemcf_sim, content_sim, top_k=20, cf_weight=0.7):
    """融合 Item-CF 协同过滤与内容相似，冷门题无缝由内容相似兜底。"""
    all_pids = set(itemcf_sim.keys()) | set(content_sim.keys())
    merged = {}
    for pid in all_pids:
        scores = defaultdict(float)
        cf_list = itemcf_sim.get(pid, [])
        ct_list = content_sim.get(pid, [])
        if cf_list and ct_list:
            for opid, sc in cf_list:
                scores[opid] += cf_weight * sc
            for opid, sc in ct_list:
                scores[opid] += (1.0 - cf_weight) * sc
        elif cf_list:
            for opid, sc in cf_list:
                scores[opid] = sc
        else:
            for opid, sc in ct_list:
                scores[opid] = sc
        ranked = sorted(scores.items(), key=lambda x: x[1], reverse=True)[:top_k]
        merged[pid] = [[opid, round(sc, 4)] for opid, sc in ranked]
    return merged


def propagate_tags_from_neighbors(similarities, problems, min_vote_ratio=0.22, max_tags=4):
    """
    基于 Item-CF 相似邻居的标签传播（Label Propagation）：
    针对 ICPC 区域赛等无官方 tags 的题目（如 1938F），利用其高相似邻居中各 tag 的
    相似度 * IDF 加权投票，自动推断潜在算法标签。
    """
    # 1. 计算全题库 tag IDF，防止高频泛化标签（如 implementation/math）无脑霸榜
    df = defaultdict(int)
    tagged_docs = 0
    for p in problems.values():
        all_t = set(p["tags"]) | set(p["analyzed_tags"])
        if all_t:
            tagged_docs += 1
            for t in all_t:
                if t != "*special":
                    df[t] += 1
    idf = {t: math.log((tagged_docs + 1.0) / (cnt + 1.0)) + 1.0 for t, cnt in df.items()}

    inferred = {}
    for pid, p in problems.items():
        if p["rating"] <= 0 or p["tags"] or p["analyzed_tags"]:
            continue
        neighbors = similarities.get(pid, [])
        if not neighbors:
            continue

        tag_votes = defaultdict(float)
        total_sim = 0.0
        for opid, sim in neighbors:
            op = problems.get(opid)
            if not op:
                continue
            ntags = set(op["tags"]) | set(op["analyzed_tags"])
            ntags.discard("*special")
            if not ntags:
                continue
            total_sim += sim
            for t in ntags:
                tag_votes[t] += sim * idf.get(t, 1.0)

        if total_sim <= 0 or not tag_votes:
            continue

        max_vote = max(tag_votes.values())
        threshold = max(total_sim * min_vote_ratio, max_vote * 0.45)
        picked = [
            t for t, v in sorted(tag_votes.items(), key=lambda x: x[1], reverse=True)
            if v >= threshold
        ][:max_tags]
        if picked:
            inferred[pid] = picked

    return inferred


def write_propagated_tags_to_cache(cache_path, inferred_tags):
    if not inferred_tags:
        return 0
    with open(cache_path, "r", encoding="utf-8") as f:
        data = json.load(f)
    updated = 0
    for p in data.get("problems", []):
        cid = p.get("contestId")
        idx = p.get("index")
        if cid is None or idx is None:
            continue
        pid = f"{cid}{idx}"
        if pid in inferred_tags and not p.get("analyzed_tags"):
            p["analyzed_tags"] = inferred_tags[pid]
            p["analyzed_status"] = "propagated_itemcf"
            updated += 1
    if updated > 0:
        save_atomic(cache_path, data)
    return updated


def save_atomic(out_path, payload):
    tmp_path = out_path + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"))
    os.replace(tmp_path, out_path)


def main():
    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    parser = argparse.ArgumentParser(description="Build offline problem similarity table for cf-like")
    parser.add_argument("--cache", default=os.path.join(repo_root, "cf_problems_cache.json"))
    parser.add_argument("--output", default=os.path.join(repo_root, "cf_item_sim.json"))
    parser.add_argument("--mode", choices=["content", "itemcf", "hybrid"], default="content")
    parser.add_argument("--submissions", default="", help="Path to user submissions JSONL for itemcf/hybrid")
    parser.add_argument("--fetch-cf-users", type=int, default=0, help="Fetch N stratified CF users first")
    parser.add_argument("--top-k", type=int, default=20)
    parser.add_argument("--min-cooccur", type=int, default=3)
    parser.add_argument("--propagate-tags", action="store_true",
                        help="Infer tags for untagged problems (e.g. ICPC mirrors) via Item-CF neighbors")
    parser.add_argument("--write-cache", action="store_true",
                        help="Write propagated tags back into cf_problems_cache.json analyzed_tags")
    args = parser.parse_args()

    t0 = time.time()
    problems = load_problems(args.cache)
    print(f"Loaded {len(problems)} problems from {args.cache}")

    if args.fetch_cf_users > 0:
        if not args.submissions:
            args.submissions = os.path.join(repo_root, "cf_submissions.jsonl")
        fetch_cf_submissions(args.fetch_cf_users, args.submissions)

    if args.mode == "content":
        sims = build_content_similarity(problems, top_k=args.top_k)
    elif args.mode == "itemcf":
        if not args.submissions or not os.path.exists(args.submissions):
            raise SystemExit("Error: --mode itemcf requires an existing --submissions JSONL file")
        sims = build_itemcf_similarity(args.submissions, problems, top_k=args.top_k, min_cooccur=args.min_cooccur)
    else:
        content_sims = build_content_similarity(problems, top_k=args.top_k)
        if args.submissions and os.path.exists(args.submissions):
            cf_sims = build_itemcf_similarity(args.submissions, problems, top_k=args.top_k, min_cooccur=args.min_cooccur)
            sims = merge_hybrid(cf_sims, content_sims, top_k=args.top_k)
        else:
            print("[Hybrid] No submissions file provided, falling back to content similarity")
            sims = content_sims

    payload = {
        "version": 1,
        "mode": args.mode,
        "generated_at": int(time.time()),
        "problem_count": len(sims),
        "similarities": sims,
    }
    if args.propagate_tags:
        inferred = propagate_tags_from_neighbors(sims, problems)
        payload["propagated_tags"] = inferred
        print(f"[LabelProp] Inferred tags for {len(inferred)} untagged rated problems")
        if args.write_cache and inferred:
            written = write_propagated_tags_to_cache(args.cache, inferred)
            print(f"[LabelProp] Wrote {written} inferred tag sets into {args.cache}")

    save_atomic(args.output, payload)
    size_mb = os.path.getsize(args.output) / (1024 * 1024)
    print(f"Saved {args.output} ({size_mb:.2f} MB, {len(sims)} problems) in {time.time() - t0:.2f}s")


if __name__ == "__main__":
    main()
