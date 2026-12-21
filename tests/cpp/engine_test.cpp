#include <butil/logging.h>
#include <json2pb/rapidjson.h>

#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <iostream>
#include <memory>
#include <string>
#include <thread>
#include <vector>

#define CHECK_TRUE(cond)                                                                           \
    do {                                                                                           \
        if (!(cond)) {                                                                             \
            std::cerr << "[FAIL] " << __FILE__ << ":" << __LINE__ << " condition failed: " #cond   \
                      << "\n";                                                                     \
            std::exit(1);                                                                          \
        }                                                                                          \
    } while (0)

#include "com/context.h"
#include "data/cfProblems.h"
#include "data/itemSimilarity.h"
#include "data/rerankModel.h"
#include "data/userProfile.h"
#include "proto/feed.pb.h"
#include "proto/http.pb.h"
#include "strategy/strategy.h"
#include "util/timeWheel.h"

namespace {

using namespace suggest;

std::shared_ptr<Feed> MakeFeed(const std::string& id,
                               int contest_id,
                               const std::string& index,
                               const std::string& title,
                               int rating,
                               int solved,
                               const std::vector<std::string>& tags,
                               const std::vector<std::string>& analyzed_tags = {}) {
    auto f = std::make_shared<Feed>();
    f->set_id(id);
    f->set_contest_id(contest_id);
    f->set_index(index);
    f->set_title(title);
    f->set_rating(rating);
    f->set_solved(solved);
    f->set_url("https://codeforces.com/problemset/problem/" + std::to_string(contest_id) + "/" + index);
    for (const auto& t : tags) f->add_tag(t);
    for (const auto& t : analyzed_tags) f->add_analyzed_tag(t);
    return f;
}

std::atomic<int> g_tw_fired{0};
void OnTimeWheelTick() {
    g_tw_fired.fetch_add(1, std::memory_order_relaxed);
}

void TestTimeWheel() {
    g_tw_fired.store(0);
    TimeWheel tw;
    tw.initTimeWheel(20, 60);  // 20ms 步长
    tw.createTimingEvent(40, OnTimeWheelTick, true);
    std::this_thread::sleep_for(std::chrono::milliseconds(130));
    tw.stop();
    const int fired = g_tw_fired.load();
    CHECK_TRUE(fired >= 2);
    std::cout << "[PASS] TestTimeWheel (fired=" << fired << ")\n";
}

void TestBitmaskAndBinarySearchRecall() {
    auto probs = std::make_shared<CfProblems>(false);
    std::vector<std::shared_ptr<Feed>> feeds = {
        MakeFeed("2047A", 2047, "A", "Easy Water", 800, 12000, {"implementation"}),
        MakeFeed("1613E", 1613, "E", "Crazy Robot", 2000, 8200, {"dfs and similar", "graphs"}),
        MakeFeed("2195F", 2195, "F", "Parabola Independence", 2000, 4100, {"dp", "graphs", "greedy"}),
        MakeFeed("1702G2", 1702, "G2", "Passable Paths (hard version)", 2000, 5600, {"data structures", "trees"}),
        MakeFeed("1938F", 1938, "F", "Regional Unrated Gem", 2100, 900, {}, {"number theory", "data structures"}),
        MakeFeed("1800S", 1800, "S", "Special Problem", 2000, 3000, {"*special", "graphs"}),
        MakeFeed("1800I", 1800, "I", "Interactive Graph", 2000, 3000, {"interactive", "graphs"}),
        MakeFeed("2300D", 2300, "D", "Hard DP", 2300, 1500, {"dp", "data structures"}),
    };
    probs->LoadFromFeedsForTest(std::move(feeds));

    // 1. 位图 + 评分二分切片：2000-2100 且包含 graphs，排除 *special 和 interactive
    bool all_enc = false;
    uint64_t gmask = probs->EncodeTagMask({"graphs"}, &all_enc);
    CHECK_TRUE(all_enc && gmask != 0ULL);
    uint64_t ex_mask = TagBitmaskRegistry::kBitSpecial | TagBitmaskRegistry::kBitInteractive;
    auto idxs = probs->QueryByRatingAndTagMask(1950, 2150, gmask, true, ex_mask);
    CHECK_TRUE(idxs.size() == 2);

    // 2. 包含 analyzed_tag 时应能通过 bitmask 召回 1938F (data structures)
    uint64_t dsmask = probs->EncodeTagMask({"data structures"}, &all_enc);
    CHECK_TRUE(all_enc && dsmask != 0ULL);
    auto ds_with_analyzed = probs->QueryByRatingAndTagMask(1950, 2150, dsmask, true, ex_mask);
    CHECK_TRUE(ds_with_analyzed.size() == 2);  // 1702G2 + 1938F
    auto ds_official_only = probs->QueryByRatingAndTagMask(1950, 2150, dsmask, false, ex_mask);
    CHECK_TRUE(ds_official_only.size() == 1);  // only 1702G2

    std::cout << "[PASS] TestBitmaskAndBinarySearchRecall\n";
}

void TestRcuConcurrentReadsAndWrites() {
    auto p1 = std::make_shared<CfProblems>(false);
    p1->LoadFromFeedsForTest({MakeFeed("1000A", 1000, "A", "Init", 1500, 5000, {"dp"})});
    CfProblemHandler::Set(p1);
    const uint64_t v0 = CfProblemHandler::SnapshotVersion();

    std::atomic<bool> stop{false};
    std::atomic<uint64_t> total_reads{0};
    std::vector<std::thread> readers;
    for (int t = 0; t < 6; ++t) {
        readers.emplace_back([&]() {
            while (!stop.load(std::memory_order_relaxed)) {
                auto snap = CfProblemHandler::Get();
                CHECK_TRUE(snap != nullptr);
                CHECK_TRUE(!snap->GetProblems().empty());
                total_reads.fetch_add(1, std::memory_order_relaxed);
            }
        });
    }

    for (int w = 0; w < 20; ++w) {
        auto pn = std::make_shared<CfProblems>(false);
        pn->LoadFromFeedsForTest({
            MakeFeed("1000A", 1000, "A", "Init", 1500, 5000, {"dp"}),
            MakeFeed("2000B", 2000 + w, "B", "Fresh", 1800, 3000, {"graphs"}),
        });
        CfProblemHandler::Set(pn);
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    stop.store(true, std::memory_order_relaxed);
    for (auto& th : readers) th.join();

    CHECK_TRUE(CfProblemHandler::SnapshotVersion() == v0 + 20);
    CHECK_TRUE(total_reads.load() > 1000);
    std::cout << "[PASS] TestRcuConcurrentReadsAndWrites (reads=" << total_reads.load()
              << ", rcu_v=" << CfProblemHandler::SnapshotVersion() << ")\n";
}

void TestVerdictDiagnosticsAndMapIrt() {
    const char* json_str = R"({
        "handle": "test_user",
        "solved_ids": ["1500A", "1700B"],
        "attempted_ids": ["1500A", "1700B", "1900C"],
        "tag_solved_obs": {"dp": [[1500, 1.1], [1700, 1.0]]},
        "tag_failed_obs": {"dp": [[1900, 1.2]]},
        "total_tle_count": 5,
        "total_early_wa_count": 2,
        "total_late_wa_count": 3,
        "tag_tle_counts": {"dp": 4},
        "tag_early_wa_counts": {"dp": 1},
        "tag_late_wa_counts": {"dp": 1},
        "attempted_problem_verdicts": {
            "1900C": {"attempts": 4, "max_passed_tests": 22, "has_tle": true, "has_early_wa": false, "has_late_wa": true}
        }
    })";
    butil::rapidjson::Document doc;
    CHECK_TRUE(!doc.Parse(json_str).HasParseError());
    auto prof = ParseClientProfileJson(doc, "test_user");
    CHECK_TRUE(prof != nullptr);
    CHECK_TRUE(prof->total_tle_count == 5);
    CHECK_TRUE(prof->tag_tle_counts["dp"] == 4);
    CHECK_TRUE(prof->attempted_problem_verdicts["1900C"].has_tle);
    CHECK_TRUE(prof->attempted_problem_verdicts["1900C"].max_passed_tests == 22);

    double theta = irt::EstimateTagAbilityMAPWeighted(
        prof->tag_solved_obs["dp"], prof->tag_failed_obs["dp"], 1600.0, true);
    CHECK_TRUE(theta > 1500.0 && theta < 1900.0);

    // 验证有界 LRU 淘汰与外部写入
    UserProfileCache::Instance().ClearForTest(2);
    UserProfileCache::Instance().PutExternalProfile("u1", prof);
    UserProfileCache::Instance().PutExternalProfile("u2", prof);
    UserProfileCache::Instance().PutExternalProfile("u3", prof);
    CHECK_TRUE(UserProfileCache::Instance().CacheSize() == 2);
    UserProfileCache::Instance().ClearForTest(500);

    std::cout << "[PASS] TestVerdictDiagnosticsAndMapIrt (theta=" << theta << ")\n";
}

void TestFilterRatingBandAndRerankModel() {
    auto probs = std::make_shared<CfProblems>(false);
    probs->LoadFromFeedsForTest({
        MakeFeed("2047A", 2047, "A", "Water 800", 800, 18000, {"dp"}),
        MakeFeed("1900C", 1900, "C", "Good DP 1900", 1900, 6200, {"dp"}),
        MakeFeed("1950D", 1950, "D", "Good DP 2000", 2000, 5100, {"dp", "trees"}),
        MakeFeed("2010E", 2010, "E", "Good DP 2100", 2100, 3800, {"dp", "data structures"}),
        MakeFeed("2800Z", 2800, "Z", "Too Hard 2800", 2800, 300, {"dp"}),
    });
    CfProblemHandler::Set(probs);

    // 注入 Item-CF 噪声边（故意把 800 分水题 2047A 挂在种子题邻居里，验证 FilterProcessor 严格拦截）
    auto sim = std::make_shared<ItemSimMap>();
    (*sim)["1850B"] = {SimilarItem{"2047A", 0.99}, SimilarItem{"1950D", 0.85}};
    ItemSimilarityTable::SetSnapshotForTest(sim);

    // 注入 14 维 Logistic + GBDT 模型快照
    auto model = std::make_shared<RerankModelData>();
    model->model_version = "unit_test_v1";
    model->bias = -0.2;
    model->weights[0] = 1.8;   // irt_fit
    model->weights[7] = 1.2;   // sim_score
    DecisionTree dt;
    dt.nodes = {
        DecisionNode{7, 0.5, 1, 2, 0.0},
        DecisionNode{-1, 0.0, -1, -1, -0.3},
        DecisionNode{-1, 0.0, -1, -1, 0.9},
    };
    model->trees.push_back(std::move(dt));
    RerankModel::SetSnapshotForTest(model);

    HttpRequest req;
    HttpResponse resp;
    Context ctx(&req, &resp, false);
    ctx.query = R"({
        "rating": 1950,
        "min_offset": -100,
        "max_offset": 200,
        "count": 3,
        "tags": ["dp"],
        "recent_solved": ["1850B"],
        "experiment_bucket": "B",
        "deterministic": true
    })";

    RecallProcessor recall;
    FilterProcessor filter;
    SortProcessor sorter;
    CHECK_TRUE(recall.Exec(&ctx) == base::OK);
    CHECK_TRUE(filter.Exec(&ctx) == base::OK);
    CHECK_TRUE(sorter.Exec(&ctx) == base::OK);

    CHECK_TRUE(!ctx.selected_indices.empty());
    for (size_t idx : ctx.selected_indices) {
        const auto& p = *ctx.cf_problems->GetProblems()[idx];
        CHECK_TRUE(p.id() != "2047A");  // 800 分水题被严格拦截
        CHECK_TRUE(p.id() != "2800Z");  // 2800 分超纲题被严格拦截
        CHECK_TRUE(p.rating() >= 1850 && p.rating() <= 2150);
    }
    // 含 Item-CF 高相似且处于甜区的 1950D 在 GBDT 精排下应排首位
    CHECK_TRUE(ctx.cf_problems->GetProblems()[ctx.selected_indices[0]]->id() == "1950D");

    std::cout << "[PASS] TestFilterRatingBandAndRerankModel (top1=1950D, 800/2800 blocked)\n";
}

}  // namespace

int main() {
    logging::SetMinLogLevel(logging::BLOG_ERROR);
    TestTimeWheel();
    TestBitmaskAndBinarySearchRecall();
    TestRcuConcurrentReadsAndWrites();
    TestVerdictDiagnosticsAndMapIrt();
    TestFilterRatingBandAndRerankModel();
    std::cout << "ALL 5 C++ ENGINE TEST SUITES PASSED!\n";
    return 0;
}
