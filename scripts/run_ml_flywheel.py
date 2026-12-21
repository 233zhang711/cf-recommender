#!/usr/bin/env python3
"""
CF-Recommender 自动化 ML 数据飞轮编排脚本（daily / weekly）。

完整闭环：
  1. [daily + weekly] 触发线上 7 日延迟 AC 归因（拉取近 14 天活跃实验用户的真实 CF AC 记录）；
  2. [weekly]         增量刷新 Item-CF 协同过滤相似题倒排表（cf_item_sim.json）；
  3. [daily + weekly] 重新拟合无官方 rating/tag 区域赛题的 Elo 难度与 TF-IDF 标签（cf_estimated_meta.json）；
  4. [daily + weekly] 融合线上 rec_impressions 真实转化标签 + 离线样本重训 14 维 LR+GBDT 精排模型（cf_rerank_model.json）；
  5. [daily + weekly] 原子覆盖写入 prod 与 staging 引擎目录，C++ 侧通过 RCU 无锁双缓冲 TimeWheel 30 分钟内零停机热更新；
  6.                  输出 flywheel_status.json 状态摘要（供 ops.html 与告警巡检读取）。
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.request
from typing import Any, Dict, List


def load_env_file(path: str) -> Dict[str, str]:
    out: Dict[str, str] = {}
    if not path or not os.path.exists(path):
        return out
    try:
        with open(path, "r", encoding="utf-8") as fh:
            for raw in fh:
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k = k.strip()
                v = v.strip().strip('"').strip("'")
                if k:
                    out[k] = v
    except Exception:
        pass
    return out


def atomic_copy(src: str, dst: str) -> bool:
    if not os.path.exists(src):
        return False
    os.makedirs(os.path.dirname(os.path.abspath(dst)), exist_ok=True)
    tmp = f"{dst}.flywheel.tmp"
    shutil.copy2(src, tmp)
    os.replace(tmp, dst)
    return True


def trigger_http_attribution(api_url: str, timeout: int = 45) -> Dict[str, Any]:
    url = api_url.rstrip("/") + "/api/v1/experiments/attribute"
    body = json.dumps({"cf_handle": "__all_recent__"}).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return {"ok": True, "url": api_url, **data}
    except Exception as exc:
        return {"ok": False, "url": api_url, "error": str(exc)}


def run_step(cmd: List[str], env: Dict[str, str], dry_run: bool = False) -> Dict[str, Any]:
    t0 = time.time()
    if dry_run:
        return {"ok": True, "dry_run": True, "cmd": " ".join(cmd), "elapsed_sec": 0.0}
    proc = subprocess.run(cmd, env=env, capture_output=True, text=True)
    elapsed = round(time.time() - t0, 2)
    return {
        "ok": proc.returncode == 0,
        "returncode": proc.returncode,
        "elapsed_sec": elapsed,
        "stdout": (proc.stdout or "").strip()[-600:],
        "stderr": (proc.stderr or "").strip()[-600:],
    }


def run_flywheel(args: argparse.Namespace) -> Dict[str, Any]:
    started_at = time.time()
    scripts_dir = os.path.dirname(os.path.abspath(__file__))
    prod_dir = os.path.abspath(args.prod_dir)
    staging_dir = os.path.abspath(args.staging_dir) if args.staging_dir else ""
    py_exe = args.python_bin or sys.executable

    env_map = dict(os.environ)
    env_map.update(load_env_file(args.env_file))
    db_url = args.database_url or env_map.get("DATABASE_URL", "")

    problems_path = os.path.join(prod_dir, "cf_problems_cache.json")
    sim_path = os.path.join(prod_dir, "cf_item_sim.json")
    elo_path = os.path.join(prod_dir, "cf_estimated_meta.json")
    rerank_path = os.path.join(prod_dir, "cf_rerank_model.json")

    report: Dict[str, Any] = {
        "mode": args.mode,
        "dry_run": bool(args.dry_run),
        "started_at": int(started_at),
        "prod_dir": prod_dir,
        "staging_dir": staging_dir,
        "stages": {},
        "synced_to_staging": [],
        "ok": True,
    }

    # Stage 1: 7-day delayed AC attribution across active experiment users
    attr_results = []
    for api_url in args.api_urls:
        if args.dry_run:
            attr_results.append({"ok": True, "dry_run": True, "url": api_url})
        else:
            attr_results.append(trigger_http_attribution(api_url))
    report["stages"]["delayed_ac_attribution"] = {
        "ok": all(r.get("ok") for r in attr_results) if attr_results else True,
        "results": attr_results,
    }

    # Stage 2 (weekly): Incremental Item-CF similarity table refresh
    if args.mode == "weekly":
        sim_cmd = [
            py_exe,
            os.path.join(scripts_dir, "refresh_item_sim_weekly.py"),
            "--problems-cache",
            problems_path,
            "--sim-file",
            sim_path,
            "--max-users",
            str(args.max_sim_users),
        ]
        sim_res = run_step(sim_cmd, env_map, dry_run=args.dry_run)
        report["stages"]["item_cf_refresh"] = sim_res
        if not sim_res["ok"]:
            # Item-CF 上游 CF 偶发抖动时保留旧表，不中断后续 Elo 与 GBDT 流程
            report["stages"]["item_cf_refresh"]["soft_failed"] = True

    # Stage 3: Unrated regional Elo + TF-IDF tag fitting
    elo_cmd = [
        py_exe,
        os.path.join(scripts_dir, "fit_unrated_elo.py"),
        "--problems",
        problems_path,
        "--sim",
        sim_path,
        "--out",
        elo_path,
    ]
    elo_res = run_step(elo_cmd, env_map, dry_run=args.dry_run)
    report["stages"]["elo_fitting"] = elo_res
    if not elo_res["ok"]:
        report["ok"] = False

    # Stage 4: 14-feature LR + GBDT reranker training (online rec_impressions + offline fallback)
    rerank_cmd = [
        py_exe,
        os.path.join(scripts_dir, "train_reranker.py"),
        "--problems",
        problems_path,
        "--sim",
        sim_path,
        "--out",
        rerank_path,
    ]
    if db_url:
        rerank_cmd.extend(["--database-url", db_url])
    rerank_res = run_step(rerank_cmd, env_map, dry_run=args.dry_run)
    report["stages"]["rerank_training"] = rerank_res
    if not rerank_res["ok"]:
        report["ok"] = False

    # Stage 5: Atomically sync refreshed model artifacts to staging engine dir (zero-downtime RCU hot reload)
    if staging_dir and os.path.isdir(staging_dir) and not args.dry_run:
        sync_files = ["cf_estimated_meta.json", "cf_rerank_model.json"]
        if args.mode == "weekly":
            sync_files.append("cf_item_sim.json")
        for fname in sync_files:
            src = os.path.join(prod_dir, fname)
            dst = os.path.join(staging_dir, fname)
            if os.path.abspath(src) != os.path.abspath(dst) and atomic_copy(src, dst):
                report["synced_to_staging"].append(fname)

    report["finished_at"] = int(time.time())
    report["elapsed_sec"] = round(time.time() - started_at, 2)

    if args.status_out and not args.dry_run:
        tmp_st = args.status_out + ".tmp"
        os.makedirs(os.path.dirname(os.path.abspath(args.status_out)), exist_ok=True)
        with open(tmp_st, "w", encoding="utf-8") as fh:
            json.dump(report, fh, ensure_ascii=False, indent=2)
        os.replace(tmp_st, args.status_out)

    return report


def main() -> None:
    ap = argparse.ArgumentParser(description="Run CF-Recommender automated ML data flywheel")
    ap.add_argument("--mode", choices=["daily", "weekly"], default="daily")
    ap.add_argument("--prod-dir", default="/opt/cf-recommender")
    ap.add_argument("--staging-dir", default="/opt/cf-recommender/staging_engine")
    ap.add_argument("--env-file", default="/opt/cf-recommender/.env")
    ap.add_argument("--database-url", default="")
    ap.add_argument("--python-bin", default="")
    ap.add_argument(
        "--api-url",
        dest="api_urls",
        action="append",
        default=[],
        help="Cloud API base URL for 7-day delayed AC attribution (repeatable)",
    )
    ap.add_argument("--max-sim-users", type=int, default=60)
    ap.add_argument("--status-out", default="/opt/cf-recommender/flywheel_status.json")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    if not args.api_urls:
        args.api_urls = ["http://127.0.0.1:8020", "http://127.0.0.1:8021"]

    report = run_flywheel(args)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if not report.get("ok"):
        sys.exit(1)


if __name__ == "__main__":
    main()
