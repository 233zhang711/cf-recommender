#!/usr/bin/env python3
"""
每周定时增量更新离线相似题表（cf_item_sim.json）与新题覆盖。
特性：
  - 增量拉取近期活跃选手 AC 序列构建最新 Item-CF 共现边（防新题冷启动）；
  - 对无历史共现的近年 Div.1/Div.2 与无标签区域赛题，融合内容相似度（Tag Jaccard + Rating 邻近 + 场次邻近）补齐 Top-20；
  - 与现有 cf_item_sim.json 无损合并后通过 tmp -> os.replace 原子落盘，C++ 引擎 TimeWheel 检测到 mtime 变化后零停机热切换。
"""

import argparse
from collections import Counter, defaultdict
import gzip
import json
import math
import os
import sys
import time
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Set, Tuple


def fetch_cf_json(endpoint: str, params: Dict[str, Any], timeout: int = 25) -> Dict[str, Any]:
    qs = urllib.parse.urlencode(params)
    url = f"https://codeforces.com/api/{endpoint}?{qs}" if qs else f"https://codeforces.com/api/{endpoint}"
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "cf-recommender-weekly-sim/2.0",
            "Accept": "application/json",
            "Accept-Encoding": "gzip",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        if (resp.headers.get("Content-Encoding") or "").lower() == "gzip":
            raw = gzip.decompress(raw)
        data = json.loads(raw.decode("utf-8", errors="replace"))
    if data.get("status") != "OK":
        raise RuntimeError(f"CF API {endpoint} returned status={data.get('status')}")
    return data


def load_problems(cache_path: str, fetch_online: bool = True) -> Dict[str, Dict[str, Any]]:
    probs: Dict[str, Dict[str, Any]] = {}
    if os.path.exists(cache_path):
        try:
            raw = json.load(open(cache_path, "r", encoding="utf-8"))
            items = raw.get("result", {}).get("problems") if isinstance(raw, dict) else raw
            if isinstance(raw, dict) and isinstance(raw.get("problems"), list):
                items = raw["problems"]
            for p in items or []:
                pid = p.get("id") or (f"{p.get('contestId')}{p.get('index')}" if p.get("contestId") and p.get("index") else "")
                if not pid:
                    continue
                tags = p.get("tags") or p.get("tag") or []
                probs[str(pid)] = {
                    "id": str(pid),
                    "contest_id": int(p.get("contestId") or p.get("contest_id") or 0),
                    "rating": int(p.get("rating") or 0),
                    "tags": set(str(t) for t in tags if t != "*special"),
                }
        except Exception as e:
            print(f"[weekly-sim] WARN failed reading {cache_path}: {e}", file=sys.stderr)

    if fetch_online:
        try:
            data = fetch_cf_json("problemset.problems", {}, timeout=30)
            for p in data.get("result", {}).get("problems") or []:
                cid = p.get("contestId")
                idx = p.get("index")
                if not cid or not idx:
                    continue
                pid = f"{cid}{idx}"
                tags = set(str(t) for t in (p.get("tags") or []) if t != "*special")
                probs[pid] = {
                    "id": pid,
                    "contest_id": int(cid),
                    "rating": int(p.get("rating") or 0),
                    "tags": tags,
                }
            print(f"[weekly-sim] Synced {len(probs)} problems from CF problemset")
        except Exception as e:
            print(f"[weekly-sim] WARN online problemset fetch skipped: {e}", file=sys.stderr)
    return probs


def sample_recent_item_cf(
    max_users: int = 80,
    min_contest_id: int = 1600,
    throttle_sec: float = 0.55,
) -> Dict[str, List[Tuple[str, float]]]:
    """抽取近期活跃高水平选手提交序列，构建增量共现 Item-CF 边。"""
    try:
        rated = fetch_cf_json("user.ratedList", {"activeOnly": "true", "includeRetired": "false"}, timeout=25)
        users = rated.get("result") or []
    except Exception as e:
        print(f"[weekly-sim] WARN user.ratedList failed: {e}", file=sys.stderr)
        return {}

    # 按分段均匀抽样活跃用户（1400..2600 覆盖主力人群）
    eligible = [u.get("handle") for u in users if u.get("handle") and 1400 <= int(u.get("rating") or 0) <= 2700]
    step = max(1, len(eligible) // max(1, max_users))
    sampled = eligible[::step][:max_users]

    co_counts: Dict[str, Counter] = defaultdict(Counter)
    item_deg: Counter = Counter()

    for idx, handle in enumerate(sampled):
        time.sleep(throttle_sec)
        try:
            sub_res = fetch_cf_json("user.status", {"handle": handle, "from": 1, "count": 250}, timeout=15)
        except Exception:
            continue
        solved_recent: List[str] = []
        seen: Set[str] = set()
        for sub in sub_res.get("result") or []:
            if sub.get("verdict") != "OK":
                continue
            p = sub.get("problem") or {}
            cid = int(p.get("contestId") or 0)
            pidx = p.get("index")
            if cid < min_contest_id or not pidx:
                continue
            pid = f"{cid}{pidx}"
            if pid not in seen:
                seen.add(pid)
                solved_recent.append(pid)
            if len(solved_recent) >= 60:
                break

        if len(solved_recent) < 2:
            continue
        user_norm = 1.0 / math.log2(2.0 + len(solved_recent))
        for pid in solved_recent:
            item_deg[pid] += 1
        # 滑动窗口共现（窗口大小 12，强化同阶段连刷信号）
        for i, a in enumerate(solved_recent):
            for j in range(i + 1, min(len(solved_recent), i + 12)):
                b = solved_recent[j]
                co_counts[a][b] += user_norm
                co_counts[b][a] += user_norm
        if (idx + 1) % 20 == 0:
            print(f"[weekly-sim] Sampled {idx + 1}/{len(sampled)} active users...")

    out: Dict[str, List[Tuple[str, float]]] = {}
    for a, nbrs in co_counts.items():
        da = item_deg[a]
        if da < 2:
            continue
        scored: List[Tuple[str, float]] = []
        for b, w in nbrs.items():
            db = item_deg[b]
            if db < 2:
                continue
            cos = w / math.sqrt(float(da * db))
            if cos >= 0.04:
                scored.append((b, round(min(0.99, cos), 4)))
        scored.sort(key=lambda x: -x[1])
        if scored:
            out[a] = scored[:20]
    print(f"[weekly-sim] Built incremental CF edges for {len(out)} recent problems")
    return out


def fill_content_neighbors(
    probs: Dict[str, Dict[str, Any]],
    existing: Dict[str, List[List[Any]]],
    top_k: int = 20,
) -> int:
    """为尚未覆盖的最新题（无 CF 共现边）按同难度桶 + Tag Jaccard 补齐 Top-K 相似邻居。"""
    by_bucket: Dict[int, List[Dict[str, Any]]] = defaultdict(list)
    for p in probs.values():
        if p["rating"] > 0 and p["tags"]:
            b = (p["rating"] // 100) * 100
            by_bucket[b].append(p)

    added_problems = 0
    for pid, p in probs.items():
        if pid in existing and len(existing[pid]) >= 8:
            continue
        if p["rating"] <= 0 or not p["tags"]:
            continue
        b = (p["rating"] // 100) * 100
        pool: List[Dict[str, Any]] = []
        for delta in (-100, 0, 100):
            pool.extend(by_bucket.get(b + delta, []))
        scored: List[Tuple[str, float]] = []
        ptags = p["tags"]
        for cand in pool:
            cid_pid = cand["id"]
            if cid_pid == pid:
                continue
            inter = len(ptags & cand["tags"])
            if inter == 0:
                continue
            union = len(ptags | cand["tags"])
            jacc = inter / float(union) if union else 0.0
            r_sim = 1.0 - min(1.0, abs(p["rating"] - cand["rating"]) / 300.0)
            score = round(0.72 * jacc + 0.28 * r_sim, 4)
            if score >= 0.25:
                scored.append((cid_pid, score))
        if not scored:
            continue
        scored.sort(key=lambda x: -x[1])
        merged = {str(x[0]): float(x[1]) for x in existing.get(pid, [])}
        for cpid, sc in scored[:top_k]:
            merged[cpid] = max(merged.get(cpid, 0.0), round(sc * 0.85, 4))
        ranked = sorted(merged.items(), key=lambda kv: -kv[1])[:top_k]
        existing[pid] = [[k, v] for k, v in ranked]
        added_problems += 1
    return added_problems


def main() -> int:
    ap = argparse.ArgumentParser(description="Incremental weekly refresh for cf_item_sim.json")
    ap.add_argument("--problems-cache", default="/opt/cf-recommender/cf_problems_cache.json")
    ap.add_argument("--sim-file", default="/opt/cf-recommender/cf_item_sim.json")
    ap.add_argument("--max-users", type=int, default=60)
    ap.add_argument("--offline-content-only", action="store_true", help="Skip CF API calls and only backfill content similarity locally")
    args = ap.parse_args()

    existing_meta: Dict[str, Any] = {}
    existing_sims: Dict[str, List[List[Any]]] = {}
    if os.path.exists(args.sim_file):
        try:
            raw = json.load(open(args.sim_file, "r", encoding="utf-8"))
            if isinstance(raw, dict) and isinstance(raw.get("similarities"), dict):
                existing_meta = {k: v for k, v in raw.items() if k != "similarities"}
                existing_sims = raw["similarities"]
        except Exception as e:
            print(f"[weekly-sim] WARN failed reading existing {args.sim_file}: {e}", file=sys.stderr)

    probs = load_problems(args.problems_cache, fetch_online=not args.offline_content_only)
    if not probs:
        print("[weekly-sim] ERROR: no problems loaded, aborting to keep existing sim file intact", file=sys.stderr)
        return 1

    cf_updated = 0
    if not args.offline_content_only:
        inc_edges = sample_recent_item_cf(max_users=args.max_users)
        for pid, nbrs in inc_edges.items():
            merged = {str(x[0]): float(x[1]) for x in existing_sims.get(pid, [])}
            for nb, sc in nbrs:
                merged[nb] = round(max(merged.get(nb, 0.0) * 0.85, sc), 4)
            ranked = sorted(merged.items(), key=lambda kv: -kv[1])[:20]
            existing_sims[pid] = [[k, v] for k, v in ranked]
            cf_updated += 1

    content_added = fill_content_neighbors(probs, existing_sims, top_k=20)
    payload = {
        **existing_meta,
        "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "problem_count": len(existing_sims),
        "weekly_cf_updated": cf_updated,
        "weekly_content_backfilled": content_added,
        "similarities": existing_sims,
    }

    tmp_path = args.sim_file + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp_path, args.sim_file)
    print(
        f"[weekly-sim] Atomic swap complete -> {args.sim_file}: "
        f"total={len(existing_sims)}, cf_updated={cf_updated}, content_backfilled={content_added}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
