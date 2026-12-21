#!/usr/bin/env python3
"""
在线 A/B 实验报表与离线策略对比评测脚本：
  1. --from-db: 读取线上 PostgreSQL rec_impressions 表，输出 A/B 曝光、CTR、跳过率、7 日真实 AC 转化率、NDCG@6 与双比例 Z 检验；
  2. --offline-replay: 对本地/指定 C++ 推荐服务发起控制变量对比（A 桶静态 IRT vs B 桶动态衰减+质量 IRT+站内反馈），量化输出动量差、收藏提权命中率与跳过题型降权效果。
"""

import argparse
import json
import os
import sys
import urllib.request
from typing import Any, Dict, List

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(REPO_ROOT, "cloud_api"))

import experiments  # noqa: E402


def _post_json(url: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with opener.open(req, timeout=8) as r:
        return json.loads(r.read().decode("utf-8"))


def run_offline_replay(base_url: str, trials: int = 12) -> None:
    # 模拟一名近两个月从 1300 快速进阶到 1900 的选手画像：
    # 早期（1年前）在 dp 1200 分卡壳多次（权重已衰减至 0.25），近期在 dp 1800-1900 赛中 1A 速切（权重 1.25）
    synthetic_profile = {
        "handle": "rising_player_eval",
        "solved_ids": ["1900A", "1901B", "1902C", "1903D"],
        "attempted_ids": ["1200C", "1201C"],
        "solved_tag_counts": {"dp": 8, "greedy": 10, "graphs": 4},
        "attempted_tag_counts": {"dp": 10, "greedy": 10, "graphs": 6},
        "failed_only_tag_counts": {"dp": 2, "graphs": 2},
        "recent_tag_counts": {"dp": 4, "greedy": 2, "graphs": 1},
        "tag_solved_obs": {
            "dp": [
                [1200, 0.25], [1200, 0.25], [1300, 0.25], [1300, 0.25],
                [1800, 1.25], [1800, 1.25], [1900, 1.28], [1900, 1.28],
            ],
            "graphs": [[1300, 0.3], [1400, 0.4], [1500, 0.9], [1500, 0.9]],
        },
        "tag_failed_obs": {
            "dp": [[1300, 0.25], [1400, 0.25]],
            "graphs": [[1600, 1.1], [1700, 1.2]],
        },
        "first_ac_count": 7,
        "total_solved_for_quality": 8,
        "total_wa_before_ac": 2,
    }

    prof = _post_json(
        f"{base_url.rstrip('/')}/Profile",
        {"username": "rising_player_eval", "rating": 1650, "client_profile": synthetic_profile},
    )
    dp_entry = next((t for t in prof.get("tags", []) if t.get("tag") == "dp"), {})
    print("=== 1. 动态时间衰减+质量 IRT vs 静态等权 IRT 对比（上升期选手 dp 专题） ===")
    print(
        f"  dynamic theta = {dp_entry.get('theta')} | static_theta = {dp_entry.get('static_theta')} "
        f"| momentum = {dp_entry.get('momentum'):+d} | 1A率 = {prof.get('first_ac_rate')}%"
    )

    # 先抽一批基准候选作为收藏集
    seed_resp = _post_json(
        f"{base_url.rstrip('/')}/Echo",
        {"username": "rising_player_eval", "rating": 1700, "count": 10, "experiment_bucket": "A"},
    )
    seed_ids = [p["id"] for p in seed_resp.get("feedList", [])[:4]]

    stats = {"A": {"bm_hits": 0, "total": 0}, "B": {"bm_hits": 0, "total": 0}}
    for bkt in ("A", "B"):
        for _ in range(trials):
            res = _post_json(
                f"{base_url.rstrip('/')}/Echo",
                {
                    "username": "rising_player_eval",
                    "rating": 1700,
                    "count": 8,
                    "experiment_bucket": bkt,
                    "bookmark_ids": seed_ids,
                    "client_profile": synthetic_profile,
                },
            )
            fl = res.get("feedList", [])
            stats[bkt]["total"] += len(fl)
            stats[bkt]["bm_hits"] += sum(1 for p in fl if p.get("id") in seed_ids)

    print("\n=== 2. 在线 A/B 分桶策略差异验证（控制变量回放） ===")
    for bkt in ("A", "B"):
        tot = max(1, stats[bkt]["total"])
        rate = stats[bkt]["bm_hits"] * 100.0 / tot
        print(f"  Bucket {bkt}: total_recs={tot}, bookmark_surface_hits={stats[bkt]['bm_hits']} ({rate:.1f}%)")


def run_from_db(dsn: str, exp_id: str, days: int) -> None:
    import psycopg

    with psycopg.connect(dsn, autocommit=True) as conn:
        with conn.cursor() as cur:
            summary = experiments.compute_experiment_summary(cur, experiment_id=exp_id, days=days)
    print(json.dumps(summary, ensure_ascii=False, indent=2))


def main() -> int:
    ap = argparse.ArgumentParser(description="Evaluate cf-recommender A/B experiment metrics")
    ap.add_argument("--from-db", action="store_true")
    ap.add_argument("--dsn", default=os.getenv("DATABASE_URL", ""))
    ap.add_argument("--experiment-id", default=experiments.DEFAULT_EXPERIMENT_ID)
    ap.add_argument("--days", type=int, default=30)
    ap.add_argument("--offline-replay", action="store_true")
    ap.add_argument("--brpc-url", default="http://127.0.0.1:18026/HttpService")
    ap.add_argument("--trials", type=int, default=12)
    args = ap.parse_args()

    if args.from_db:
        if not args.dsn:
            print("ERROR: --dsn or DATABASE_URL required for --from-db", file=sys.stderr)
            return 1
        run_from_db(args.dsn, args.experiment_id, args.days)
    elif args.offline_replay:
        run_offline_replay(args.brpc_url, args.trials)
    else:
        ap.print_help()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
