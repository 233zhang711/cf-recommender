import os
import sys
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "scripts")))

import experiments
import fit_unrated_elo
import observability
import planner
import run_ml_flywheel
import tempfile
import train_reranker


class TestV10Upgrades(unittest.TestCase):
    def test_custom_focus_tags_override(self):
        prof = [
            {"tag": "graphs", "theta": 1800, "solved": 20, "momentum": -80},
            {"tag": "data structures", "theta": 1850, "solved": 20, "momentum": -50},
            {"tag": "dp", "theta": 2200, "solved": 80, "momentum": 10},
            {"tag": "math", "theta": 2150, "solved": 90, "momentum": 0},
            {"tag": "greedy", "theta": 2100, "solved": 100, "momentum": 0},
            {"tag": "binary search", "theta": 2050, "solved": 40, "momentum": 0},
        ]
        tier = planner.resolve_target_tier("master", 1900)
        res = planner.analyze_roi_weaknesses(prof, 1900, tier, custom_focus_tags=["dp"])
        self.assertEqual(res["focus_tags"][0], "dp")
        self.assertEqual(len(res["focus_tags"]), 2)

    def test_swap_plan_task_enforces_tag_and_dedup(self):
        plan_obj = {
            "current_rating": 1900,
            "target_tier": {"key": "master", "target_rating": 2120},
            "days": [
                {
                    "day": 1,
                    "phase": "foundation",
                    "focus_tag": "data structures",
                    "tasks": [
                        {"id": "1702G2", "title": "Old DS", "rating": 2000, "tag": ["data structures"], "solved": False},
                        {"id": "1700C", "title": "Keep DS", "rating": 2000, "tag": ["data structures"], "solved": False},
                    ],
                }
            ],
        }

        def fake_fetch(_payload):
            return [
                {"id": "1702G2", "title": "Duplicate Old", "rating": 2000, "tag": ["data structures"]},
                {"id": "1674G", "title": "Wrong Topic", "rating": 2000, "tag": ["graphs", "dp"]},
                {"id": "2047A", "title": "Too Easy", "rating": 800, "tag": ["data structures"]},
                {"id": "2044H", "title": "Fresh DS", "rating": 2100, "tag": ["data structures", "dp"]},
            ]

        updated, rep = planner.swap_plan_task(plan_obj, 1, "1702G2", fake_fetch)
        self.assertIsNotNone(rep)
        self.assertEqual(rep["id"], "2044H")
        self.assertEqual(updated["days"][0]["tasks"][0]["id"], "2044H")
        self.assertEqual(updated["days"][0]["tasks"][1]["id"], "1700C")

    def test_observability_collector_and_prometheus(self):
        col = observability.MetricsCollector()
        col.record_http("/api/v1/health", 200, 1.5)
        col.record_http("/api/v1/planner/current", 200, 12.4)
        col.record_http("/api/v1/planner/generate", 500, 45.0)
        py_snap = col.snapshot_python()
        self.assertEqual(py_snap["requests_total"], 3)
        self.assertEqual(py_snap["errors_5xx_total"], 1)
        self.assertGreaterEqual(py_snap["latency_p99_ms"], 12.4)

        cpp_snap = {
            "rss_mb": 61.5,
            "problem_pool_size": 10845,
            "elo_estimated_count": 87,
            "traffic": {"echo_p99_us": 420},
            "channels": {"bitmask_hits": 120, "item_cf_hits": 80, "fallback_hits": 3, "rerank_model_calls": 65},
            "cache": {"hit_rate_pct": 91.5, "singleflight_coalesced": 14},
        }
        prom = observability.build_prometheus_text(py_snap, cpp_snap)
        self.assertIn("cfrec_api_requests_total 3", prom)
        self.assertIn("cfrec_cpp_rss_mb 61.5", prom)
        self.assertIn('cfrec_cpp_recall_channel_hits_total{channel="bitmask"} 120', prom)

    def test_elo_newton_map_monotonicity(self):
        # 2400 选手都过、1800 选手都没过 -> 拟合难度应落在 ~2100 附近
        obs = [(2400.0, 1.0, 1.0), (2350.0, 1.0, 1.0), (1800.0, 0.0, 1.0), (1850.0, 0.0, 1.0)]
        b = fit_unrated_elo.fit_elo_newton_map(obs, prior_mean=2000.0)
        self.assertGreater(b, 1950.0)
        self.assertLess(b, 2250.0)

    def test_gbdt_tree_evaluation_and_auc(self):
        auc_perfect = train_reranker.compute_auc([0, 0, 1, 1], [0.1, 0.2, 0.8, 0.9])
        self.assertAlmostEqual(auc_perfect, 1.0)
        tree = [
            {"f": 0, "thr": 0.5, "l": 1, "r": 2, "v": 0.0},
            {"f": -1, "thr": 0.0, "l": -1, "r": -1, "v": -0.4},
            {"f": -1, "thr": 0.0, "l": -1, "r": -1, "v": 0.7},
        ]
        f_hi = [0.8] + [0.0] * 13
        f_lo = [0.2] + [0.0] * 13
        self.assertAlmostEqual(train_reranker.eval_tree(tree, f_hi), 0.7)
        self.assertAlmostEqual(train_reranker.eval_tree(tree, f_lo), -0.4)

    def test_host_metrics_alerts_and_error_sanitization(self):
        host = observability.collect_host_metrics()
        self.assertGreaterEqual(host["cpu_cores"], 1)
        self.assertGreaterEqual(host["mem_total_mb"], 0.0)
        self.assertGreaterEqual(host["disk_total_gb"], 0.0)

        col = observability.MetricsCollector()
        col.record_error(
            "POST",
            "/api/v1/planner/generate?token=secret123",
            500,
            "RuntimeError",
            "failed connecting postgresql://user:pass@127.0.0.1/db with Bearer abc.def",
            "Traceback: password=my_pw",
        )
        errs = col.snapshot_recent_errors()
        self.assertEqual(len(errs), 1)
        self.assertNotIn("secret123", errs[0]["path"])
        self.assertNotIn("user:pass", errs[0]["detail"])
        self.assertNotIn("abc.def", errs[0]["detail"])
        self.assertNotIn("my_pw", errs[0]["traceback"])

        py_ok = {"requests_total": 50, "errors_5xx_total": 0, "error_rate_pct": 0.0, "rate_limited_429_total": 0}
        cpp_ok = {"rss_mb": 68.0, "rerank_model_loaded": True, "cache": {"cf_api_errors": 0}, "traffic": {"echo_p99_us": 200}}
        host_ok = {"mem_used_pct": 45.0, "disk_used_pct": 30.0, "load_per_core": 0.4, "load_1m": 0.8, "cpu_cores": 2}
        col.record_timeseries_point(py_ok, cpp_ok, host_ok, force=True)
        self.assertEqual(len(col.snapshot_timeseries()), 1)

        ev_ok = observability.evaluate_alerts(py_ok, cpp_ok, host_ok, {"closed": False, "requests_waiting": 0})
        self.assertEqual(ev_ok["status"], "ok")
        self.assertEqual(ev_ok["alerts"], [])

        ev_crit = observability.evaluate_alerts(
            {"requests_total": 20, "errors_5xx_total": 3, "error_rate_pct": 15.0, "rate_limited_429_total": 0},
            None,
            {"mem_used_pct": 93.5, "disk_used_pct": 91.0, "load_per_core": 3.0, "load_1m": 6.0, "cpu_cores": 2},
            {"closed": True},
            redis_ok=False,
            pg_ok=False,
        )
        self.assertEqual(ev_crit["status"], "critical")
        codes = {a["code"] for a in ev_crit["alerts"]}
        self.assertIn("CPP_ENGINE_DOWN", codes)
        self.assertIn("HOST_MEM_CRIT", codes)
        self.assertIn("HOST_DISK_CRIT", codes)
        self.assertIn("API_5XX_RATE_CRIT", codes)
        self.assertIn("PG_DOWN", codes)
        self.assertIn("REDIS_DOWN", codes)

        prom = observability.build_prometheus_text(py_ok, cpp_ok, host_ok)
        self.assertIn("cfrec_cpp_up 1", prom)
        self.assertIn("cfrec_host_memory_used_percent 45.0", prom)

    def test_experiment_summary_all_and_default_id(self):
        self.assertEqual(experiments.DEFAULT_EXPERIMENT_ID, "rec_v3_gbdt_dyn_irt")

        class FakeCursor:
            def __init__(self):
                self._step = 0

            def execute(self, _sql, _params=None):
                self._step += 1

            def fetchall(self):
                if self._step == 1:
                    return [("rec_v3_gbdt_dyn_irt", 4, 2)]
                return [
                    ("A", "req1", "alice", 1, True, False, False, False, None),
                    ("A", "req1", "alice", 2, False, False, True, False, None),
                    ("B", "req2", "bob", 1, True, True, False, True, 900),
                    ("B", "req2", "bob", 2, False, False, False, False, None),
                ]

        summary = experiments.compute_experiment_summary(FakeCursor(), experiment_id="all", days=30)
        self.assertEqual(summary["experiment_id"], "all")
        self.assertEqual(len(summary["available_experiments"]), 1)
        self.assertEqual(summary["buckets"]["A"]["impressions"], 2)
        self.assertEqual(summary["buckets"]["B"]["ac_7d_count"], 1)
        self.assertAlmostEqual(summary["buckets"]["B"]["median_time_to_ac_min"], 15.0)

    def test_ml_flywheel_dry_run_and_reranker_fallback(self):
        # Empty/invalid database URL should gracefully fall back without raising
        X_on, y_on, g_on = train_reranker.load_online_impression_samples("", {}, set())
        self.assertEqual((X_on, y_on, g_on), ([], [], []))

        with tempfile.TemporaryDirectory() as td:
            env_file = os.path.join(td, ".env")
            with open(env_file, "w", encoding="utf-8") as fh:
                fh.write("# comment\nDATABASE_URL='postgresql://u:p@localhost/db'\nAPP_ENV=staging\n")
            parsed = run_ml_flywheel.load_env_file(env_file)
            self.assertEqual(parsed["APP_ENV"], "staging")
            self.assertEqual(parsed["DATABASE_URL"], "postgresql://u:p@localhost/db")

            src_f = os.path.join(td, "src.json")
            dst_f = os.path.join(td, "sub", "dst.json")
            with open(src_f, "w", encoding="utf-8") as fh:
                fh.write('{"ok":true}')
            self.assertTrue(run_ml_flywheel.atomic_copy(src_f, dst_f))
            self.assertTrue(os.path.exists(dst_f))

            class DummyArgs:
                mode = "weekly"
                prod_dir = td
                staging_dir = ""
                env_file = ""
                database_url = ""
                python_bin = sys.executable
                api_urls = ["http://127.0.0.1:8020"]
                max_sim_users = 10
                status_out = ""
                dry_run = True

            rep = run_ml_flywheel.run_flywheel(DummyArgs())
            self.assertTrue(rep["ok"])
            self.assertIn("delayed_ac_attribution", rep["stages"])
            self.assertIn("item_cf_refresh", rep["stages"])
            self.assertIn("elo_fitting", rep["stages"])
            self.assertIn("rerank_training", rep["stages"])


if __name__ == "__main__":
    unittest.main()
