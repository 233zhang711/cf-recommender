import os
import sys
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "scripts")))

import fit_unrated_elo
import observability
import planner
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


if __name__ == "__main__":
    unittest.main()
