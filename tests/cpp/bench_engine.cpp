#include <butil/logging.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <iomanip>
#include <iostream>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "data/cfProblems.h"
#include "util/config.h"

namespace {

using namespace suggest;

// 复现优化前 v9.0 架构：全局 std::mutex + std::map<int, vector> + unordered_set<size_t> 标签交集
class LegacyMutexRecallIndex {
public:
    explicit LegacyMutexRecallIndex(const std::shared_ptr<const CfProblems>& probs) : probs_(probs) {
        const auto& list = probs->GetProblems();
        for (size_t i = 0; i < list.size(); ++i) {
            const auto& p = *list[i];
            if (p.rating() > 0) rating_map_[p.rating()].push_back(i);
            for (int t = 0; t < p.tag_size(); ++t) tag_map_[p.tag(t)].push_back(i);
            for (int t = 0; t < p.analyzed_tag_size(); ++t) tag_map_[p.analyzed_tag(t)].push_back(i);
        }
    }

    size_t Query(int low_r, int high_r, const std::vector<std::string>& tags) {
        std::shared_ptr<const CfProblems> snap;
        {
            std::lock_guard<std::mutex> lk(mu_);
            snap = probs_;
        }
        std::unordered_set<size_t> tag_set;
        for (const auto& t : tags) {
            auto it = tag_map_.find(t);
            if (it != tag_map_.end()) {
                tag_set.insert(it->second.begin(), it->second.end());
            }
        }
        size_t hits = 0;
        auto lo = rating_map_.lower_bound(low_r);
        auto hi = rating_map_.upper_bound(high_r);
        const auto& list = snap->GetProblems();
        for (auto it = lo; it != hi; ++it) {
            for (size_t idx : it->second) {
                if (tag_set.count(idx) == 0) continue;
                bool special = false;
                for (int k = 0; k < list[idx]->tag_size(); ++k) {
                    if (list[idx]->tag(k) == "*special") {
                        special = true;
                        break;
                    }
                }
                if (!special) ++hits;
            }
        }
        return hits;
    }

private:
    std::mutex mu_;
    std::shared_ptr<const CfProblems> probs_;
    std::map<int, std::vector<size_t>> rating_map_;
    std::unordered_map<std::string, std::vector<size_t>> tag_map_;
};

struct BenchResult {
    double qps = 0.0;
    double p50_us = 0.0;
    double p95_us = 0.0;
    double p99_us = 0.0;
    size_t checksum = 0;
};

template <typename Fn>
BenchResult RunConcurrentBench(int threads, int iters_per_thread, Fn&& fn) {
    std::vector<std::vector<int64_t>> thread_lat(static_cast<size_t>(threads));
    std::atomic<size_t> checksum{0};
    const auto t0 = std::chrono::steady_clock::now();

    std::vector<std::thread> workers;
    workers.reserve(static_cast<size_t>(threads));
    for (int tid = 0; tid < threads; ++tid) {
        workers.emplace_back([&, tid]() {
            auto& lats = thread_lat[static_cast<size_t>(tid)];
            lats.reserve(static_cast<size_t>(iters_per_thread));
            size_t local_sum = 0;
            for (int i = 0; i < iters_per_thread; ++i) {
                const auto s = std::chrono::steady_clock::now();
                local_sum += fn(tid, i);
                const auto e = std::chrono::steady_clock::now();
                lats.push_back(std::chrono::duration_cast<std::chrono::nanoseconds>(e - s).count());
            }
            checksum.fetch_add(local_sum, std::memory_order_relaxed);
        });
    }
    for (auto& w : workers) w.join();
    const auto t1 = std::chrono::steady_clock::now();

    const double total_sec =
        std::chrono::duration_cast<std::chrono::duration<double>>(t1 - t0).count();
    std::vector<int64_t> all_ns;
    all_ns.reserve(static_cast<size_t>(threads) * static_cast<size_t>(iters_per_thread));
    for (const auto& v : thread_lat) all_ns.insert(all_ns.end(), v.begin(), v.end());
    std::sort(all_ns.begin(), all_ns.end());

    auto pct = [&](double p) -> double {
        size_t idx = std::min(all_ns.size() - 1, static_cast<size_t>(p * all_ns.size()));
        return static_cast<double>(all_ns[idx]) / 1000.0;
    };

    BenchResult res;
    res.qps = static_cast<double>(all_ns.size()) / std::max(1e-9, total_sec);
    res.p50_us = pct(0.50);
    res.p95_us = pct(0.95);
    res.p99_us = pct(0.99);
    res.checksum = checksum.load();
    return res;
}

}  // namespace

int main(int argc, char* argv[]) {
    logging::SetMinLogLevel(logging::BLOG_ERROR);
    std::string cache_path = (argc > 1) ? argv[1] : "cf_problems_cache.json";
    Config::Instance().set_cache_file_path(cache_path);
    CfProblemHandler::Load();
    auto probs = CfProblemHandler::Get();
    if (!probs || probs->GetProblems().empty()) {
        std::cerr << "Failed to load problems from: " << cache_path << "\n";
        return 1;
    }

    LegacyMutexRecallIndex legacy(probs);

    struct QuerySpec {
        int lo;
        int hi;
        std::vector<std::string> tags;
        uint64_t mask;
    };
    std::vector<QuerySpec> queries = {
        {1700, 2100, {"dp"}, probs->EncodeTagMask({"dp"})},
        {1800, 2200, {"graphs", "trees"}, probs->EncodeTagMask({"graphs", "trees"})},
        {1500, 1900, {"data structures"}, probs->EncodeTagMask({"data structures"})},
        {1200, 1600, {"greedy", "binary search"}, probs->EncodeTagMask({"greedy", "binary search"})},
    };

    std::cout << "=== CF-Recommender C++ Recall Engine A/B Benchmark ===\n";
    std::cout << "Dataset: " << probs->GetProblems().size() << " real CF problems (" << cache_path << ")\n";
    std::cout << std::fixed << std::setprecision(1);

    for (int threads : {1, 4, 8}) {
        const int iters = (threads == 1) ? 4000 : 2500;
        auto old_res = RunConcurrentBench(threads, iters, [&](int tid, int i) -> size_t {
            const auto& q = queries[static_cast<size_t>((tid + i) % queries.size())];
            return legacy.Query(q.lo, q.hi, q.tags);
        });
        auto new_res = RunConcurrentBench(threads, iters, [&](int tid, int i) -> size_t {
            const auto& q = queries[static_cast<size_t>((tid + i) % queries.size())];
            auto snap = CfProblemHandler::Get();
            return snap->QueryByRatingAndTagMask(
                           q.lo, q.hi, q.mask, true, TagBitmaskRegistry::kBitSpecial)
                .size();
        });

        const double speedup = new_res.qps / std::max(1.0, old_res.qps);
        std::cout << "\n[Threads=" << threads << ", total_ops=" << (threads * iters) << "]\n"
                  << "  Old (Mutex + map + unordered_set): QPS=" << old_res.qps
                  << " | P50=" << old_res.p50_us << "us | P95=" << old_res.p95_us
                  << "us | P99=" << old_res.p99_us << "us\n"
                  << "  New (RCU + sorted + 64b Bitmask) : QPS=" << new_res.qps
                  << " | P50=" << new_res.p50_us << "us | P95=" << new_res.p95_us
                  << "us | P99=" << new_res.p99_us << "us\n"
                  << "  Speedup: " << std::setprecision(2) << speedup << "x"
                  << " (checksum match: " << (old_res.checksum == new_res.checksum ? "YES" : "NO")
                  << ")\n"
                  << std::setprecision(1);
    }
    return 0;
}
