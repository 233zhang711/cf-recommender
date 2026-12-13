#!/usr/bin/env python3
"""
Codeforces 同色段位真实抽样任务（离线/定时增量运行）

流程：
1. 调用 Codeforces `user.ratedList?activeOnly=true` 拉取全站当前活跃选手列表，按 9 个官方颜色段位分桶；
2. 每个段位按策略抽取未采样或最久未刷新的真实选手，拉取其完整提交记录 `user.status`；
3. 用与网页端完全一致的时间衰减/去重逻辑构造 `client_profile`，请求本机 C++ bRPC `/HttpService/Profile` 算出完全同口径的各专题 `theta`；
4. 写入 PostgreSQL `tier_samples`（支持断点续采、增量扩充，不丢失历史样本），并重算每个 `(tier_key, tag)` 的真实分位点 `P10 / P25 / P50 / P75 / P90 / P95 / P99 / mean` 写入 `tier_benchmarks`，同时清除 Redis 缓存。
"""

import argparse
import gzip
import json
import math
import os
import random
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

import psycopg
import redis

TIERS = [
    ("NB", 800, 1200),
    ("PP", 1200, 1400),
    ("SP", 1400, 1600),
    ("EX", 1600, 1900),
    ("CM", 1900, 2100),
    ("MS", 2100, 2300),
    ("IM", 2300, 2400),
    ("GM", 2400, 3000),
    ("LGM", 3000, 5000),
]

CORE_TAGS = [
    "dp",
    "greedy",
    "graphs",
    "trees",
    "data structures",
    "binary search",
    "math",
    "constructive algorithms",
    "number theory",
    "strings",
    "implementation",
    "sortings",
]


def load_env_file(path: str) -> None:
    if not path or not os.path.isfile(path):
        return
    with open(path, "r", encoding="utf-8") as fp:
        for line in fp:
            s = line.strip()
            if not s or s.startswith("#") or "=" not in s:
                continue
            k, v = s.split("=", 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k and k not in os.environ:
                os.environ[k] = v


def tier_of_rating(rating: int) -> str:
    for key, low, high in TIERS:
        if low <= rating < high:
            return key
    return "NB" if rating < 800 else "LGM"


def normalize_exact_title(title: str) -> str:
    return " ".join(str(title or "").strip().lower().split())


def normalize_base_title(title: str) -> str:
    s = normalize_exact_title(title)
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
                s = s[:idx].rstrip(" :-")
    return s


def build_client_profile(handle: str, subs: List[Dict[str, Any]]) -> Dict[str, Any]:
    """与 web/app.js 中的 buildClientProfile 保持完全一致口径。"""
    solved_ids: List[str] = []
    solved_set = set()
    attempted_set = set()
    participated_contests = set()
    solved_exact_titles = set()
    solved_base_title_max_rating: Dict[str, int] = {}
    recent_solved_ids: List[str] = []
    solved_meta: Dict[str, Tuple[int, List[str], int]] = {}
    failed_meta: Dict[str, Tuple[int, List[str], int]] = {}

    now_sec = int(time.time())

    for sub in subs:
        if not isinstance(sub, dict):
            continue
        prob = sub.get("problem")
        if not isinstance(prob, dict):
            continue
        cid = prob.get("contestId")
        idx = prob.get("index")
        if not isinstance(cid, int) or not idx:
            continue
        pid = f"{cid}{idx}"
        rating = int(prob.get("rating") or 0)
        tags = prob.get("tags") if isinstance(prob.get("tags"), list) else []
        ts = int(sub.get("creationTimeSeconds") or now_sec)
        author = sub.get("author") or {}
        if 0 < cid < 100000 and author.get("participantType") in ("CONTESTANT", "OUT_OF_COMPETITION", "VIRTUAL"):
            participated_contests.add(cid)

        verdict = sub.get("verdict")
        if verdict == "OK":
            if pid not in solved_set:
                solved_set.add(pid)
                solved_ids.append(pid)
                if len(recent_solved_ids) < 15:
                    recent_solved_ids.append(pid)
                name = prob.get("name")
                if name:
                    solved_exact_titles.add(normalize_exact_title(name))
                    base = normalize_base_title(name)
                    if base:
                        solved_base_title_max_rating[base] = max(solved_base_title_max_rating.get(base, 0), rating)
                solved_meta[pid] = (rating, tags, ts)
        elif verdict and verdict != "COMPILATION_ERROR":
            attempted_set.add(pid)
            if pid not in failed_meta:
                failed_meta[pid] = (rating, tags, ts)

    attempted_set -= solved_set

    def decay_weight(ts: int) -> float:
        days = max(0.0, (now_sec - ts) / 86400.0)
        return max(0.2, round(math.exp(-days / 240.0) * 1000.0) / 1000.0)

    solved_tag_counts: Dict[str, int] = {}
    attempted_tag_sets: Dict[str, set] = {}
    failed_only_tag_sets: Dict[str, set] = {}
    recent_tag_counts: Dict[str, int] = {}
    tag_solved_obs: Dict[str, List[List[float]]] = {}
    tag_failed_obs: Dict[str, List[List[float]]] = {}

    for pid, (rating, tags, ts) in solved_meta.items():
        w = decay_weight(ts)
        is_recent = (now_sec - ts) <= 30 * 86400
        for tag in tags:
            solved_tag_counts[tag] = solved_tag_counts.get(tag, 0) + 1
            attempted_tag_sets.setdefault(tag, set()).add(pid)
            if is_recent:
                recent_tag_counts[tag] = recent_tag_counts.get(tag, 0) + 1
            if rating > 0:
                tag_solved_obs.setdefault(tag, []).append([rating, w])

    for pid, (rating, tags, ts) in failed_meta.items():
        if pid in solved_set:
            continue
        w = decay_weight(ts)
        for tag in tags:
            attempted_tag_sets.setdefault(tag, set()).add(pid)
            failed_only_tag_sets.setdefault(tag, set()).add(pid)
            if rating > 0:
                tag_failed_obs.setdefault(tag, []).append([rating, w])

    return {
        "handle": handle,
        "solved_ids": solved_ids,
        "attempted_ids": list(attempted_set),
        "participated_contests": list(participated_contests),
        "solved_exact_titles": list(solved_exact_titles),
        "solved_base_title_max_rating": solved_base_title_max_rating,
        "recent_solved_ids": recent_solved_ids,
        "solved_tag_counts": solved_tag_counts,
        "attempted_tag_counts": {t: len(s) for t, s in attempted_tag_sets.items()},
        "failed_only_tag_counts": {t: len(s) for t, s in failed_only_tag_sets.items()},
        "recent_tag_counts": recent_tag_counts,
        "tag_solved_obs": tag_solved_obs,
        "tag_failed_obs": tag_failed_obs,
    }


def fetch_json(url: str, timeout: int = 20, retries: int = 3) -> Optional[Dict[str, Any]]:
    for attempt in range(retries):
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": "cf-recommender-sampler/1.1",
                "Accept": "application/json",
                "Accept-Encoding": "gzip",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw_bytes = resp.read()
                if (resp.headers.get("Content-Encoding") or "").lower() == "gzip":
                    raw_bytes = gzip.decompress(raw_bytes)
                return json.loads(raw_bytes.decode("utf-8", errors="replace"))
        except urllib.error.HTTPError as e:
            if e.code in (429, 502, 503, 504):
                time.sleep(2.5 * (attempt + 1))
                continue
            return None
        except Exception:
            time.sleep(1.5 * (attempt + 1))
    return None


def call_local_profile(brpc_url: str, handle: str, rating: int, client_profile: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    payload = json.dumps(
        {
            "username": handle,
            "rating": rating,
            "client_profile": client_profile,
        },
        ensure_ascii=False,
    ).encode("utf-8")
    req = urllib.request.Request(
        brpc_url,
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return json.loads(resp.read().decode("utf-8", errors="replace"))
    except Exception:
        return None


def percentile(sorted_vals: List[float], p: float) -> float:
    n = len(sorted_vals)
    if n == 0:
        return 0.0
    if n == 1:
        return float(sorted_vals[0])
    pos = (p / 100.0) * (n - 1)
    lo = int(math.floor(pos))
    hi = int(math.ceil(pos))
    if lo == hi:
        return float(sorted_vals[lo])
    frac = pos - lo
    return float(sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac)


def compute_composite_axes(tag_map: Dict[str, Tuple[int, int]], rating: int) -> Dict[str, int]:
    """与 web/app.js 中的 extractDonkAxes 完全一致，补充计算两个合并轴。"""
    out: Dict[str, int] = {}
    for axis_key, primary_tag, alt_tag in [
        ("__axis_graphs__", "graphs", "trees"),
        ("__axis_greedy__", "greedy", "constructive algorithms"),
    ]:
        p = tag_map.get(primary_tag)
        a = tag_map.get(alt_tag)
        if p and a:
            w1 = max(1, p[1])
            w2 = max(1, a[1])
            out[axis_key] = int(round((p[0] * w1 + a[0] * w2) / (w1 + w2)))
        elif p:
            out[axis_key] = p[0]
        elif a:
            out[axis_key] = a[0]
        else:
            out[axis_key] = max(800, rating - 100)
    return out


def rebuild_benchmarks(conn, redis_url: str, min_samples_per_tag: int = 8) -> int:
    with conn.cursor() as cur:
        cur.execute("SELECT tier_key, tag_thetas_json FROM tier_samples")
        rows = cur.fetchall()

    # tier_key -> tag -> list[float]
    buckets: Dict[str, Dict[str, List[float]]] = {}
    for tk, raw_json in rows:
        try:
            d = json.loads(raw_json or "{}")
        except Exception:
            continue
        if not isinstance(d, dict):
            continue
        tmap = buckets.setdefault(str(tk), {})
        core_vals: List[float] = []
        for tag, theta in d.items():
            if not isinstance(theta, (int, float)) or theta <= 0:
                continue
            tmap.setdefault(str(tag), []).append(float(theta))
            if tag in CORE_TAGS:
                core_vals.append(float(theta))
        if core_vals:
            tmap.setdefault("__overall__", []).append(sum(core_vals) / len(core_vals))

    upserted = 0
    with conn.cursor() as cur:
        for tk, tmap in buckets.items():
            for tag, vals in tmap.items():
                if len(vals) < min_samples_per_tag:
                    continue
                vals.sort()
                n = len(vals)
                mean_v = sum(vals) / n
                cur.execute(
                    """
                    INSERT INTO tier_benchmarks
                        (tier_key, tag, sample_count, p10, p25, p50, p75, p90, p95, p99, mean_val, updated_at)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW())
                    ON CONFLICT (tier_key, tag) DO UPDATE SET
                        sample_count = EXCLUDED.sample_count,
                        p10 = EXCLUDED.p10,
                        p25 = EXCLUDED.p25,
                        p50 = EXCLUDED.p50,
                        p75 = EXCLUDED.p75,
                        p90 = EXCLUDED.p90,
                        p95 = EXCLUDED.p95,
                        p99 = EXCLUDED.p99,
                        mean_val = EXCLUDED.mean_val,
                        updated_at = NOW()
                    """,
                    (
                        tk,
                        tag,
                        n,
                        percentile(vals, 10),
                        percentile(vals, 25),
                        percentile(vals, 50),
                        percentile(vals, 75),
                        percentile(vals, 90),
                        percentile(vals, 95),
                        percentile(vals, 99),
                        mean_v,
                    ),
                )
                upserted += 1

    try:
        r = redis.Redis.from_url(redis_url, decode_responses=True, socket_timeout=3)
        r.delete("cf:tier_benchmarks:v1")
    except Exception:
        pass
    return upserted


def main() -> int:
    parser = argparse.ArgumentParser(description="Sample real Codeforces users per color tier and compute empirical tag theta percentiles")
    parser.add_argument("--env-file", default="/opt/cf-recommender/.env")
    parser.add_argument("--brpc-url", default="http://127.0.0.1/HttpService/Profile")
    parser.add_argument("--per-tier", type=int, default=35, help="New users to sample per tier in this run")
    parser.add_argument("--max-per-tier", type=int, default=300, help="Target cap of stored samples per tier")
    parser.add_argument("--sleep", type=float, default=0.75, help="Seconds to sleep between CF user.status calls")
    parser.add_argument("--seed", type=int, default=0, help="Optional random seed")
    parser.add_argument("--rebuild-only", action="store_true", help="Only recompute tier_benchmarks from existing tier_samples")
    args = parser.parse_args()

    load_env_file(args.env_file)
    db_url = os.getenv("DATABASE_URL", "")
    redis_url = os.getenv("REDIS_URL", "redis://127.0.0.1:6379/0")
    if not db_url:
        print("[sampler] ERROR: DATABASE_URL not set", file=sys.stderr)
        return 1

    if args.seed:
        random.seed(args.seed)

    with psycopg.connect(db_url, autocommit=True) as conn:
        if args.rebuild_only:
            cnt = rebuild_benchmarks(conn, redis_url)
            print(f"[sampler] Rebuilt {cnt} benchmark rows from existing samples.")
            return 0

        # 读取已有样本
        with conn.cursor() as cur:
            cur.execute("SELECT handle_lower, tier_key FROM tier_samples")
            existing = {str(r[0]): str(r[1]) for r in cur.fetchall()}

        tier_existing_counts: Dict[str, int] = {}
        for tk in existing.values():
            tier_existing_counts[tk] = tier_existing_counts.get(tk, 0) + 1

        print("[sampler] Fetching Codeforces active ratedList...", flush=True)
        rl = fetch_json("https://codeforces.com/api/user.ratedList?activeOnly=true&includeRetired=false", timeout=45, retries=3)
        if not rl or rl.get("status") != "OK" or not isinstance(rl.get("result"), list):
            print("[sampler] ERROR: failed to fetch user.ratedList", file=sys.stderr)
            return 2

        users_by_tier: Dict[str, List[Tuple[str, int]]] = {k: [] for k, _, _ in TIERS}
        for u in rl["result"]:
            if not isinstance(u, dict):
                continue
            handle = str(u.get("handle") or "").strip()
            rating = int(u.get("rating") or 0)
            if not handle or rating <= 0:
                continue
            tk = tier_of_rating(rating)
            if handle.lower() in existing:
                continue
            users_by_tier[tk].append((handle, rating))

        # 每个段位按分层均匀抽样（避免全扎在段位边界）
        selected_queue: List[Tuple[str, str, int]] = []
        for tk, _, _ in TIERS:
            pool = users_by_tier[tk]
            cur_cnt = tier_existing_counts.get(tk, 0)
            need = min(args.per_tier, max(0, args.max_per_tier - cur_cnt), len(pool))
            if need <= 0:
                print(f"[sampler] Tier {tk}: already has {cur_cnt}/{args.max_per_tier} samples, skipping.", flush=True)
                continue
            pool.sort(key=lambda x: x[1])
            # 按 rating 排序后分成 need 个等宽切片，每个切片随机取 1 人，保证覆盖段位低/中/高
            step = len(pool) / float(need)
            picks: List[Tuple[str, int]] = []
            for i in range(need):
                lo = int(i * step)
                hi = max(lo + 1, int((i + 1) * step))
                picks.append(random.choice(pool[lo:hi]))
            random.shuffle(picks)
            for h, r in picks:
                selected_queue.append((tk, h, r))
            print(f"[sampler] Tier {tk}: pool={len(pool)}, existing={cur_cnt}, queued={len(picks)}", flush=True)

        # 交错各段位采样，这样即使中途提前看效果，所有 9 个段位也都同步增长！
        by_tk: Dict[str, List[Tuple[str, str, int]]] = {}
        for item in selected_queue:
            by_tk.setdefault(item[0], []).append(item)
        interleaved: List[Tuple[str, str, int]] = []
        max_len = max((len(v) for v in by_tk.values()), default=0)
        for i in range(max_len):
            for tk, _, _ in TIERS:
                lst = by_tk.get(tk) or []
                if i < len(lst):
                    interleaved.append(lst[i])

        total_q = len(interleaved)
        print(f"[sampler] Starting sampling {total_q} active CF users across {len(by_tk)} tiers...", flush=True)
        sampled_ok = 0
        skipped_low = 0
        failed_api = 0
        t0 = time.time()

        for idx, (tk, handle, rating) in enumerate(interleaved, 1):
            st = fetch_json(
                f"https://codeforces.com/api/user.status?handle={urllib.parse.quote(handle)}&from=1&count=3000",
                timeout=18,
                retries=2,
            )
            if not st or st.get("status") != "OK" or not isinstance(st.get("result"), list):
                failed_api += 1
                time.sleep(max(1.2, args.sleep))
                continue

            subs = st["result"]
            cprof = build_client_profile(handle, subs)
            total_solved = len(cprof["solved_ids"])
            if total_solved < 15:
                skipped_low += 1
                time.sleep(args.sleep)
                continue

            prof_res = call_local_profile(args.brpc_url, handle, rating, cprof)
            if not prof_res or not isinstance(prof_res.get("tags"), list):
                failed_api += 1
                time.sleep(args.sleep)
                continue

            tag_map: Dict[str, Tuple[int, int]] = {}
            tag_thetas: Dict[str, int] = {}
            for item in prof_res["tags"]:
                if not isinstance(item, dict) or not item.get("tag"):
                    continue
                tag_name = str(item["tag"])
                theta_val = int(item.get("theta") or 0)
                solved_cnt = int(item.get("solved") or 0)
                if theta_val > 0 and (tag_name in CORE_TAGS or solved_cnt >= 3):
                    tag_map[tag_name] = (theta_val, solved_cnt)
                    tag_thetas[tag_name] = theta_val

            tag_thetas.update(compute_composite_axes(tag_map, rating))

            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO tier_samples (handle_lower, handle, tier_key, rating, total_solved, tag_thetas_json, sampled_at)
                    VALUES (%s, %s, %s, %s, %s, %s, NOW())
                    ON CONFLICT (handle_lower) DO UPDATE SET
                        handle = EXCLUDED.handle,
                        tier_key = EXCLUDED.tier_key,
                        rating = EXCLUDED.rating,
                        total_solved = EXCLUDED.total_solved,
                        tag_thetas_json = EXCLUDED.tag_thetas_json,
                        sampled_at = NOW()
                    """,
                    (handle.lower(), handle, tk, rating, total_solved, json.dumps(tag_thetas, ensure_ascii=False)),
                )
            sampled_ok += 1

            # 每 30 个样本增量刷新一次基准表，随时可见最新进度
            if sampled_ok % 30 == 0:
                bm_cnt = rebuild_benchmarks(conn, redis_url)
                elapsed = int(time.time() - t0)
                print(
                    f"[sampler] Progress {idx}/{total_q} | ok={sampled_ok} low={skipped_low} err={failed_api} | benchmarks={bm_cnt} | {elapsed}s",
                    flush=True,
                )

            time.sleep(args.sleep)

        bm_cnt = rebuild_benchmarks(conn, redis_url)
        elapsed = int(time.time() - t0)
        print(
            f"[sampler] DONE! sampled_ok={sampled_ok}, skipped_low={skipped_low}, failed_api={failed_api}, benchmark_rows={bm_cnt}, elapsed={elapsed}s",
            flush=True,
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
