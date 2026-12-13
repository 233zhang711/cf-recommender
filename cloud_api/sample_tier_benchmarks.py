#!/usr/bin/env python3
"""
Codeforces 同色段位真实抽样任务（支持每月定时全量刷新 + 严格 maxRating 纯度过滤）

纯度规则：
- 样本必须满足 `low <= rating < high` 且 `maxRating < high`（防止高分段掉分大佬或小号污染低分段分布）；
- 优先从近 6 个月活跃选手（`activeOnly=true`）按分数段分层均匀抽样；
- 若高分段（如 IM / GM / LGM）近 6 个月纯样本不足目标人数，自动从近 18 个月内上线过的非退役选手中补充；
- 支持每月增量刷新：自动剔除历史样本中已升段/掉段/maxRating 超标的账号，优先补齐缺口并刷新超过 `--refresh-days` 天的旧样本。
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
    ("LGM", 3000, 6000),
]

TIER_BOUNDS = {k: (lo, hi) for k, lo, hi in TIERS}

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


def is_pure_tier_member(tier_key: str, rating: int, max_rating: int) -> bool:
    """严格要求当前 rating 与历史最高 maxRating 均不超过该段位上限，杜绝掉分干扰。"""
    bounds = TIER_BOUNDS.get(tier_key)
    if not bounds:
        return False
    low, high = bounds
    if tier_key == "NB":
        return 1 <= rating < high and 1 <= max_rating < high
    return low <= rating < high and low <= max_rating < high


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
                "User-Agent": "cf-recommender-sampler/1.2",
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


def stratified_pick(pool: List[Tuple[str, int, int]], need: int) -> List[Tuple[str, int, int]]:
    if need <= 0 or not pool:
        return []
    if len(pool) <= need:
        out = list(pool)
        random.shuffle(out)
        return out
    pool_sorted = sorted(pool, key=lambda x: x[1])
    step = len(pool_sorted) / float(need)
    picks: List[Tuple[str, int, int]] = []
    for i in range(need):
        lo = int(i * step)
        hi = max(lo + 1, int((i + 1) * step))
        picks.append(random.choice(pool_sorted[lo:hi]))
    random.shuffle(picks)
    return picks


def main() -> int:
    parser = argparse.ArgumentParser(description="Sample pure Codeforces users per color tier (rating & maxRating in tier)")
    parser.add_argument("--env-file", default="/opt/cf-recommender/.env")
    parser.add_argument("--brpc-url", default="http://127.0.0.1/HttpService/Profile")
    parser.add_argument("--per-tier", type=int, default=300, help="Max users to sample/refresh per tier in this run")
    parser.add_argument("--max-per-tier", type=int, default=300, help="Target stored sample cap per tier")
    parser.add_argument("--refresh-days", type=int, default=25, help="Refresh existing samples older than N days")
    parser.add_argument("--sleep", type=float, default=0.60, help="Seconds to sleep between CF user.status calls")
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
        with conn.cursor() as cur:
            cur.execute("ALTER TABLE tier_samples ADD COLUMN IF NOT EXISTS max_rating INT NOT NULL DEFAULT 0")

        if args.rebuild_only:
            cnt = rebuild_benchmarks(conn, redis_url)
            print(f"[sampler] Rebuilt {cnt} benchmark rows from existing samples.")
            return 0

        # 1. 拉取活跃 ratedList（6 个月活跃）
        print("[sampler] Fetching Codeforces active ratedList...", flush=True)
        rl_active = fetch_json(
            "https://codeforces.com/api/user.ratedList?activeOnly=true&includeRetired=false",
            timeout=45,
            retries=3,
        )
        if not rl_active or rl_active.get("status") != "OK" or not isinstance(rl_active.get("result"), list):
            print("[sampler] ERROR: failed to fetch active user.ratedList", file=sys.stderr)
            return 2

        live_user_map: Dict[str, Tuple[str, int, int]] = {}
        active_by_tier: Dict[str, List[Tuple[str, int, int]]] = {k: [] for k, _, _ in TIERS}
        active_handles_lower: set = set()

        for u in rl_active["result"]:
            if not isinstance(u, dict):
                continue
            handle = str(u.get("handle") or "").strip()
            rating = int(u.get("rating") or 0)
            max_rating = int(u.get("maxRating") or rating)
            if not handle or rating <= 0:
                continue
            hl = handle.lower()
            live_user_map[hl] = (handle, rating, max_rating)
            tk = tier_of_rating(rating)
            if is_pure_tier_member(tk, rating, max_rating):
                active_by_tier[tk].append((handle, rating, max_rating))
                active_handles_lower.add(hl)

        # 若任意段位纯活跃人数不足 max_per_tier，再拉全量非退役 ratedList 补充（仅取近 18 个月内上线过的选手）
        short_tiers = {tk for tk, lst in active_by_tier.items() if len(lst) < args.max_per_tier}
        fallback_by_tier: Dict[str, List[Tuple[str, int, int]]] = {k: [] for k, _, _ in TIERS}
        if short_tiers:
            print(f"[sampler] High/sparse tiers {sorted(short_tiers)} need fallback pool; fetching extended ratedList...", flush=True)
            rl_all = fetch_json(
                "https://codeforces.com/api/user.ratedList?activeOnly=false&includeRetired=false",
                timeout=90,
                retries=2,
            )
            if rl_all and rl_all.get("status") == "OK" and isinstance(rl_all.get("result"), list):
                cutoff_online = int(time.time()) - 18 * 30 * 86400
                for u in rl_all["result"]:
                    if not isinstance(u, dict):
                        continue
                    handle = str(u.get("handle") or "").strip()
                    rating = int(u.get("rating") or 0)
                    max_rating = int(u.get("maxRating") or rating)
                    last_online = int(u.get("lastOnlineTimeSeconds") or 0)
                    if not handle or rating <= 0:
                        continue
                    hl = handle.lower()
                    if hl not in live_user_map:
                        live_user_map[hl] = (handle, rating, max_rating)
                    tk = tier_of_rating(rating)
                    if tk in short_tiers and last_online >= cutoff_online and is_pure_tier_member(tk, rating, max_rating):
                        if hl not in active_handles_lower:
                            fallback_by_tier[tk].append((handle, rating, max_rating))

        # 2. 清理历史样本中 maxRating 超标或已换段的污染样本，并回填合法样本的 max_rating
        now_ts = int(time.time())
        refresh_cutoff = now_ts - max(1, args.refresh_days) * 86400
        with conn.cursor() as cur:
            cur.execute("SELECT handle_lower, tier_key, rating, max_rating, EXTRACT(EPOCH FROM sampled_at)::BIGINT FROM tier_samples")
            existing_rows = cur.fetchall()

        purged = 0
        kept_fresh: Dict[str, set] = {k: set() for k, _, _ in TIERS}
        stale_queue_by_tier: Dict[str, List[Tuple[str, int, int]]] = {k: [] for k, _, _ in TIERS}

        with conn.cursor() as cur:
            for hl, tk, old_r, old_mr, sampled_ts in existing_rows:
                hl = str(hl)
                tk = str(tk)
                live = live_user_map.get(hl)
                if live:
                    h_live, r_live, mr_live = live
                    if not is_pure_tier_member(tk, r_live, mr_live):
                        cur.execute("DELETE FROM tier_samples WHERE handle_lower = %s", (hl,))
                        purged += 1
                        continue
                    if int(old_mr or 0) != mr_live or int(old_r or 0) != r_live:
                        cur.execute(
                            "UPDATE tier_samples SET rating = %s, max_rating = %s WHERE handle_lower = %s",
                            (r_live, mr_live, hl),
                        )
                    if int(sampled_ts or 0) < refresh_cutoff:
                        stale_queue_by_tier[tk].append((h_live, r_live, mr_live))
                    else:
                        kept_fresh[tk].add(hl)
                else:
                    # 未出现在当前非退役榜单中，若无 max_rating 记录则清理以保证纯度
                    if int(old_mr or 0) <= 0 or not is_pure_tier_member(tk, int(old_r or 0), int(old_mr or 0)):
                        cur.execute("DELETE FROM tier_samples WHERE handle_lower = %s", (hl,))
                        purged += 1
                    else:
                        kept_fresh[tk].add(hl)

        if purged > 0:
            bm_after_purge = rebuild_benchmarks(conn, redis_url)
            print(f"[sampler] Purged {purged} impure/tier-drifted samples (rebuilt {bm_after_purge} benchmarks).", flush=True)

        # 3. 为每个段位规划采样队列：先补足缺口至 max_per_tier，再刷新过期样本
        by_tk: Dict[str, List[Tuple[str, str, int, int]]] = {}
        for tk, _, _ in TIERS:
            fresh_set = kept_fresh[tk]
            stale_list = stale_queue_by_tier[tk]
            stale_set = {x[0].lower() for x in stale_list}
            exclude_set = fresh_set | stale_set

            primary_candidates = [u for u in active_by_tier[tk] if u[0].lower() not in exclude_set]
            extra_candidates = [u for u in fallback_by_tier[tk] if u[0].lower() not in exclude_set]

            cur_total = len(fresh_set) + len(stale_list)
            need_new = max(0, args.max_per_tier - cur_total)
            picked: List[Tuple[str, int, int]] = []

            if need_new > 0:
                p1 = stratified_pick(primary_candidates, min(need_new, args.per_tier))
                picked.extend(p1)
                rem = min(need_new, args.per_tier) - len(picked)
                if rem > 0 and extra_candidates:
                    picked.extend(stratified_pick(extra_candidates, rem))

            # 剩余额度用于刷新超过 refresh-days 天的旧样本
            rem_budget = max(0, args.per_tier - len(picked))
            if rem_budget > 0 and stale_list:
                picked.extend(stale_list[:rem_budget])

            if picked:
                by_tk[tk] = [(tk, h, r, mr) for (h, r, mr) in picked]

            print(
                f"[sampler] Tier {tk}: pure_active={len(active_by_tier[tk])}, fallback={len(fallback_by_tier[tk])}, "
                f"kept_fresh={len(fresh_set)}, stale={len(stale_list)}, queued={len(picked)}",
                flush=True,
            )

        # 交错各段位采样，保证全 9 段位同步扩充
        interleaved: List[Tuple[str, str, int, int]] = []
        max_len = max((len(v) for v in by_tk.values()), default=0)
        for i in range(max_len):
            for tk, _, _ in TIERS:
                lst = by_tk.get(tk) or []
                if i < len(lst):
                    interleaved.append(lst[i])

        total_q = len(interleaved)
        print(f"[sampler] Starting pure sampling of {total_q} CF users across {len(by_tk)} tiers...", flush=True)
        sampled_ok = 0
        skipped_low = 0
        failed_api = 0
        t0 = time.time()

        for idx, (tk, handle, rating, max_rating) in enumerate(interleaved, 1):
            st = fetch_json(
                f"https://codeforces.com/api/user.status?handle={urllib.parse.quote(handle)}&from=1&count=3000",
                timeout=20,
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
                    INSERT INTO tier_samples (handle_lower, handle, tier_key, rating, max_rating, total_solved, tag_thetas_json, sampled_at)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, NOW())
                    ON CONFLICT (handle_lower) DO UPDATE SET
                        handle = EXCLUDED.handle,
                        tier_key = EXCLUDED.tier_key,
                        rating = EXCLUDED.rating,
                        max_rating = EXCLUDED.max_rating,
                        total_solved = EXCLUDED.total_solved,
                        tag_thetas_json = EXCLUDED.tag_thetas_json,
                        sampled_at = NOW()
                    """,
                    (handle.lower(), handle, tk, rating, max_rating, total_solved, json.dumps(tag_thetas, ensure_ascii=False)),
                )
            sampled_ok += 1

            if sampled_ok % 45 == 0:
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
