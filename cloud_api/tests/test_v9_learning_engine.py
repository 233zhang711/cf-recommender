"""v9.0 动态学习引擎单元测试：覆盖 FSRS-4.5、冲分路径规划器与在线 A/B 延迟 AC 归因。"""

import os
import sys
import time
import unittest

CLOUD_API_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if CLOUD_API_DIR not in sys.path:
    sys.path.insert(0, CLOUD_API_DIR)

import experiments  # noqa: E402
import fsrs  # noqa: E402
import planner  # noqa: E402


class TestFsrsAlgorithm(unittest.TestCase):
    def test_retrievability_boundary(self):
        # FSRS-4.5 定义：当经过天数 t == stability S 时，R(S, S) == 0.9
        self.assertAlmostEqual(fsrs.fsrs_retrievability(10.0, 10.0), 0.9, places=4)
        self.assertAlmostEqual(fsrs.fsrs_retrievability(0.0, 10.0), 1.0, places=4)
        self.assertLess(fsrs.fsrs_retrievability(30.0, 10.0), 0.9)

    def test_monotonic_intervals_and_lapse(self):
        now = 1_700_000_000.0
        ivls = fsrs.preview_fsrs_intervals(0.0, 5.0, 0, 0, "new", None, now_ts=now)
        self.assertLess(ivls["1"], ivls["2"])
        self.assertLess(ivls["2"], ivls["3"])
        self.assertLess(ivls["3"], ivls["4"])

        # 第一次 Good -> 第二次 Good 稳定性应明显增长
        s1 = fsrs.fsrs_review_step(0.0, 5.0, 0, 0, "new", None, rating=3, now_ts=now)
        s2 = fsrs.fsrs_review_step(
            s1["stability"], s1["difficulty"], s1["reps"], s1["lapses"], s1["state"],
            s1["last_review_ts"], rating=3, now_ts=now + s1["interval_days"] * 86400,
        )
        self.assertGreater(s2["stability"], s1["stability"])
        self.assertGreaterEqual(s2["interval_days"], s1["interval_days"])

        # 遗忘（Again=1）应触发 lapses+1 且间隔回落至 1 天
        s3 = fsrs.fsrs_review_step(
            s2["stability"], s2["difficulty"], s2["reps"], s2["lapses"], s2["state"],
            s2["last_review_ts"], rating=1, now_ts=now + (s1["interval_days"] + s2["interval_days"]) * 86400,
        )
        self.assertEqual(s3["lapses"], 1)
        self.assertEqual(s3["interval_days"], 1)
        self.assertLess(s3["stability"], s2["stability"])

    def test_init_from_mastery_and_due_view(self):
        now = 1_700_000_000.0
        step_ed = fsrs.init_fsrs_from_mastery("editorial_ac", 0, 0.0, 5.0, 0, "new", None, now_ts=now)
        self.assertIsNotNone(step_ed)
        self.assertEqual(step_ed["interval_days"], 1)

        step_ind = fsrs.init_fsrs_from_mastery("independent_ac", 0, 0.0, 5.0, 0, "new", None, now_ts=now)
        self.assertIsNotNone(step_ind)
        self.assertGreaterEqual(step_ind["interval_days"], 3)

        # 已有排期时不会覆盖
        self.assertIsNone(fsrs.init_fsrs_from_mastery("editorial_ac", 2, 5.0, 5.0, 0, "review", now, now_ts=now))

        view = fsrs.compute_card_fsrs_view(
            {
                "mastery_grade": "editorial_ac",
                "stuck_tags": ["状态设计"],
                "fsrs_stability": 2.0,
                "fsrs_difficulty": 6.0,
                "fsrs_reps": 1,
                "fsrs_lapses": 0,
                "fsrs_state": "review",
                "last_review_sec": now - 3 * 86400,
                "due_sec": now - 3600,
            },
            now_ts=now,
        )
        self.assertTrue(view["is_due"])
        self.assertLess(view["retrievability"], 0.9)


class TestRatingGainPlanner(unittest.TestCase):
    def test_roi_analysis_picks_weakest_struggled_axes(self):
        target = planner.resolve_target_tier("cm", 1550)
        self.assertEqual(target["key"], "cm")

        profile_tags = [
            {"tag": "dp", "theta": 1400, "momentum": -50, "solved": 5, "struggled": True},
            {"tag": "graphs", "theta": 1450, "momentum": 0, "solved": 6, "struggled": False},
            {"tag": "greedy", "theta": 1850, "momentum": 40, "solved": 35, "struggled": False},
            {"tag": "math", "theta": 1820, "momentum": 10, "solved": 25, "struggled": False},
            {"tag": "data structures", "theta": 1700, "momentum": 0, "solved": 14, "struggled": False},
            {"tag": "binary search", "theta": 1880, "momentum": 20, "solved": 30, "struggled": False},
        ]
        bench = {
            "dp": {"sample_count": 20, "p50": 1920},
            "__axis_graphs__": {"sample_count": 20, "p50": 1910},
            "__axis_greedy__": {"sample_count": 20, "p50": 1900},
        }
        res = planner.analyze_roi_weaknesses(profile_tags, 1550, target, bench)
        self.assertEqual(res["focus_tags"][0], "dp")
        self.assertEqual(res["focus_tags"][1], "graphs")

        # 构建 7 天计划并验证无重复题 + 自动打卡进度同步
        counter = [0]

        def fake_fetch(payload):
            out = []
            for _ in range(4):
                counter[0] += 1
                out.append({
                    "id": f"200{counter[0]}C",
                    "title": f"Mock Problem {counter[0]}",
                    "rating": payload["rating"],
                    "tag": payload.get("tags") or ["dp"],
                })
            return out

        plan = planner.build_structured_plan(res, 1550, 7, fake_fetch, due_fsrs_items=[{"id": "1954D", "title": "CB", "rating": 1800}])
        self.assertEqual(len(plan["days"]), 7)
        all_pids = [t["id"] for d in plan["days"] for t in d["tasks"]]
        self.assertEqual(len(all_pids), len(set(all_pids)))

        planner.sync_plan_progress(plan, {all_pids[0], all_pids[1]})
        self.assertEqual(plan["completed_tasks"], 2)
        self.assertTrue(plan["days"][0]["completed"])

    def test_planner_rejects_800_leak_and_picks_real_weakness(self):
        # 复现 1901 -> 黄名(MS) 场景：不得把最强项(dp/greedy)选成短板，且严禁 800 分水题或 2700 超纲题混入
        target = planner.resolve_target_tier("master", 1901)
        self.assertEqual(target["bench_key"], "MS")
        tags = [
            {"tag": "graphs", "theta": 2206, "momentum": -116, "solved": 37, "struggled": False},
            {"tag": "trees", "theta": 2208, "momentum": -154, "solved": 26, "struggled": False},
            {"tag": "binary search", "theta": 2270, "momentum": -97, "solved": 41, "struggled": False},
            {"tag": "math", "theta": 2326, "momentum": -127, "solved": 191, "struggled": False},
            {"tag": "data structures", "theta": 2352, "momentum": -110, "solved": 54, "struggled": False},
            {"tag": "greedy", "theta": 2368, "momentum": -119, "solved": 234, "struggled": False},
            {"tag": "dp", "theta": 2419, "momentum": -79, "solved": 114, "struggled": False},
        ]
        ms_bench = {
            "__axis_graphs__": {"sample_count": 300, "p50": 2493.0},
            "data structures": {"sample_count": 300, "p50": 2569.0},
            "math": {"sample_count": 300, "p50": 2500.5},
            "dp": {"sample_count": 300, "p50": 2567.0},
            "binary search": {"sample_count": 300, "p50": 2402.5},
            "__axis_greedy__": {"sample_count": 300, "p50": 2413.0},
        }
        res = planner.analyze_roi_weaknesses(tags, 1901, target, ms_bench)
        self.assertEqual(res["focus_tags"][0], "graphs")
        self.assertIn(res["focus_tags"][1], ("data structures", "math"))

        # 即使没有任何 benchmark，也绝不能把最强的 dp 排第一
        res_nobench = planner.analyze_roi_weaknesses(tags, 1901, target, {})
        self.assertEqual(res_nobench["focus_tags"][0], "graphs")

        seq = [0]

        def noisy_fetch(payload):
            seq[0] += 1
            r = payload["rating"]
            return [
                {"id": f"2047A_{seq[0]}", "title": "800 leak", "rating": 800, "tag": ["greedy"]},
                {"id": f"2700Z_{seq[0]}", "title": "2700 leak", "rating": 2700, "tag": ["dp"]},
                {"id": f"2000C_{seq[0]}", "title": "Good 1", "rating": r, "tag": payload.get("tags") or ["graphs"]},
                {"id": f"2001D_{seq[0]}", "title": "Good 2", "rating": r + 100, "tag": payload.get("tags") or ["graphs"]},
            ]

        plan = planner.build_structured_plan(res, 1901, 14, noisy_fetch)
        all_ratings = [t["rating"] for d in plan["days"] for t in d["tasks"]]
        self.assertTrue(all(1700 <= r <= 2350 for r in all_ratings), f"Out-of-band ratings: {all_ratings}")


class TestExperimentsAndAttribution(unittest.TestCase):
    def test_z_test_and_ndcg(self):
        # 显著提升场景：A 10/200 (5%) vs B 28/200 (14%)
        sig = experiments.two_proportion_z_test(10, 200, 28, 200)
        self.assertTrue(sig["significant"])
        self.assertLess(sig["p_value"], 0.01)
        self.assertGreater(sig["lift_abs"], 8.0)

        # 无差异场景
        ns = experiments.two_proportion_z_test(10, 100, 11, 100)
        self.assertFalse(ns["significant"])

        # NDCG@6：理想排序为 1.0，把高转化题排后面应 < 1.0
        self.assertAlmostEqual(experiments.compute_ndcg_at_k([3, 2, 1, 0, 0, 0], 6), 1.0, places=4)
        self.assertLess(experiments.compute_ndcg_at_k([0, 0, 0, 1, 2, 3], 6), 0.7)

    def test_delayed_ac_attribution_window(self):
        base_ts = int(time.time()) - 3 * 86400

        class _FakeCur:
            def __init__(self):
                self.updated = []
                self.rowcount = 0

            def execute(self, sql, params=None):
                if "SELECT id, problem_id" in sql:
                    self._rows = [
                        (1, "1954D", base_ts),            # 命中：曝光后 2 天 AC
                        (2, "1902E", base_ts),            # 拒绝：曝光前 1 天就 AC 了
                        (3, "2042C", base_ts - 10 * 86400),  # 拒绝：超过 7 天归因窗口
                    ]
                    self.rowcount = len(self._rows)
                elif "UPDATE rec_impressions" in sql:
                    self.updated.append(params)
                    self.rowcount = 1

            def fetchall(self):
                return self._rows

        cur = _FakeCur()
        matched = experiments.attribute_delayed_ac(
            cur,
            "tourist",
            {
                "1954D": base_ts + 2 * 86400,
                "1902E": base_ts - 86400,
                "2042C": base_ts + 100,  # 距离 base_ts - 10d 已超 7 天
            },
        )
        self.assertEqual(matched, 1)
        self.assertEqual(len(cur.updated), 1)
        self.assertEqual(cur.updated[0][2], 1)  # imp_id == 1
        self.assertEqual(cur.updated[0][1], 2 * 86400)


if __name__ == "__main__":
    unittest.main()
