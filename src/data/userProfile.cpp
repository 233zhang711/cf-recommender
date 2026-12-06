#include "data/userProfile.h"

#include <butil/logging.h>
#include <json2pb/rapidjson.h>

#include <algorithm>
#include <cmath>
#include <unordered_map>
#include <utility>
#include <vector>

#include "client/cfClient.h"
#include "util/config.h"
#include "util/jsonUtils.h"

namespace suggest {
namespace irt {

double EstimateTagAbilityMAP(const std::vector<int>& solved_ratings,
                             const std::vector<int>& failed_ratings,
                             double global_rating) {
    if (solved_ratings.empty() && failed_ratings.empty()) {
        // 未练过的 tag 从略低于全局水平起步，避免冷启动劝退
        return std::clamp(global_rating - 100.0, 800.0, 3500.0);
    }

    // 针对 OJ “只交有把握的题”导致的纯正样本漂移，添加软上界伪负观测（p80 + 200）
    std::vector<std::pair<double, double>> pseudo_fails;
    if (!solved_ratings.empty()) {
        std::vector<int> sorted = solved_ratings;
        std::sort(sorted.begin(), sorted.end());
        const size_t p80_idx =
            static_cast<size_t>(std::floor(0.8 * static_cast<double>(sorted.size() - 1)));
        const double p80 = static_cast<double>(sorted[p80_idx]);
        pseudo_fails.emplace_back(p80 + 200.0, 1.0);
        if (solved_ratings.size() >= 5 && failed_ratings.empty()) {
            pseudo_fails.emplace_back(p80 + 300.0, 0.5);
        }
    }

    // 高斯先验 N(global_rating, sigma^2)，防止全对/全错时 MLE 发散到无穷
    constexpr double kPriorSigma = 280.0;
    constexpr double kInvVar = 1.0 / (kPriorSigma * kPriorSigma);
    constexpr double kAlpha2 = kCfEloAlpha * kCfEloAlpha;

    double theta = std::clamp(global_rating, 800.0, 3500.0);
    for (int iter = 0; iter < 15; ++iter) {
        double grad = -(theta - global_rating) * kInvVar;
        double hess = -kInvVar;  // 严格小于 0（严格凹函数）

        for (int b : solved_ratings) {
            if (b <= 0) continue;
            const double p = PredictSolveProb(theta, static_cast<double>(b));
            grad += kCfEloAlpha * (1.0 - p);
            hess -= kAlpha2 * p * (1.0 - p);
        }
        for (int b : failed_ratings) {
            if (b <= 0) continue;
            const double p = PredictSolveProb(theta, static_cast<double>(b));
            grad -= kCfEloAlpha * p;
            hess -= kAlpha2 * p * (1.0 - p);
        }
        for (const auto& pf : pseudo_fails) {
            const double p = PredictSolveProb(theta, pf.first);
            grad -= pf.second * kCfEloAlpha * p;
            hess -= pf.second * kAlpha2 * p * (1.0 - p);
        }

        const double step = grad / hess;  // hess < 0，故 theta - step 沿梯度上升
        theta = std::clamp(theta - step, 800.0, 3500.0);
        if (std::abs(step) < 1e-2) {
            break;
        }
    }

    return theta;
}

double EstimateTagAbility(const std::vector<int>& solved_ratings,
                          int failed_only_count,
                          double global_rating) {
    std::vector<int> synthetic_fails;
    if (failed_only_count > 0) {
        int fail_level = static_cast<int>(std::clamp(global_rating, 800.0, 3500.0));
        if (!solved_ratings.empty()) {
            int max_solved = *std::max_element(solved_ratings.begin(), solved_ratings.end());
            fail_level = std::min(fail_level, max_solved + 150);
        }
        synthetic_fails.assign(static_cast<size_t>(std::min(failed_only_count, 10)), fail_level);
    }
    return EstimateTagAbilityMAP(solved_ratings, synthetic_fails, global_rating);
}

const std::vector<std::string>& GetPrerequisiteTags(const std::string& tag) {
    static const std::unordered_map<std::string, std::vector<std::string>> kPrereqGraph = {
        {"dp", {"greedy", "math", "implementation"}},
        {"trees", {"dfs and similar", "graphs"}},
        {"flows", {"graphs", "shortest paths"}},
        {"graph matchings", {"graphs", "dfs and similar"}},
        {"shortest paths", {"graphs", "data structures"}},
        {"dsu", {"graphs", "trees"}},
        {"data structures", {"binary search", "sortings"}},
        {"string suffix structures", {"strings", "hashing"}},
        {"fft", {"math", "divide and conquer"}},
        {"number theory", {"math"}},
        {"combinatorics", {"math", "dp"}},
        {"probabilities", {"math", "combinatorics", "dp"}},
        {"bitmasks", {"dp", "brute force"}},
        {"divide and conquer", {"binary search", "sortings"}},
        {"meet-in-the-middle", {"binary search", "bitmasks"}},
        {"2-sat", {"graphs", "dfs and similar"}},
        {"matrices", {"math", "dp"}},
        {"ternary search", {"binary search", "math"}},
        {"games", {"math", "dp"}},
        {"geometry", {"math", "sortings"}},
    };
    static const std::vector<std::string> kEmpty;
    auto it = kPrereqGraph.find(tag);
    return it != kPrereqGraph.end() ? it->second : kEmpty;
}

}  // namespace irt

std::shared_ptr<const UserProfile> UserProfileCache::GetUserProfile(const std::string& handle) {
    if (handle.empty()) {
        return nullptr;
    }

    const std::time_t now = std::time(nullptr);
    const int ttl = Config::Instance().user_cache_ttl_sec();

    std::shared_ptr<UserProfile> stale_entry;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        auto it = cache_.find(handle);
        if (it != cache_.end()) {
            if (ttl > 0 && (now - it->second->updated_at) < ttl) {
                return it->second;
            }
            stale_entry = it->second;
        }
    }

    auto fresh = FetchFromCodeforces(handle);
    if (fresh) {
        std::lock_guard<std::mutex> lock(mutex_);
        cache_[handle] = fresh;
        return fresh;
    }

    // API 失败时优雅降级到旧缓存
    return stale_entry;
}

std::shared_ptr<UserProfile> UserProfileCache::FetchFromCodeforces(const std::string& handle) {
    butil::rapidjson::Document doc;
    if (CfClient::FetchUserSubmissions(handle, doc) != base::OK) {
        LOG(WARNING) << "Failed to fetch submissions for user: " << handle;
        return nullptr;
    }

    if (!doc.HasMember("status") || !doc["status"].IsString() ||
        std::string(doc["status"].GetString()) != "OK") {
        LOG(WARNING) << "CF user.status returned non-OK for handle: " << handle;
        return nullptr;
    }

    if (!doc.HasMember("result") || !doc["result"].IsArray()) {
        return nullptr;
    }

    auto profile = std::make_shared<UserProfile>();
    profile->handle = handle;
    profile->updated_at = std::time(nullptr);

    constexpr std::time_t kRecentWindowSec = 30 * 24 * 3600;
    constexpr size_t kMaxRecentSeeds = 15;

    struct AttemptedMeta {
        int rating = 0;
        std::vector<std::string> tags;
    };
    std::unordered_map<std::string, AttemptedMeta> attempted_problems;

    const auto& submissions = doc["result"];
    for (butil::rapidjson::SizeType i = 0; i < submissions.Size(); ++i) {
        const auto& sub = submissions[i];
        if (!sub.IsObject() || !sub.HasMember("problem") || !sub["problem"].IsObject()) {
            continue;
        }
        const auto& prob = sub["problem"];
        int contest_id = 0;
        std::string index;
        if (!utils::get_rapidjon_int(prob, "contestId", contest_id, false) ||
            !utils::get_rapidjon_string(prob, "index", index, false)) {
            continue;
        }
        const std::string problem_id = std::to_string(contest_id) + index;

        int prob_rating = 0;
        utils::get_rapidjon_int(prob, "rating", prob_rating, false);

        std::string verdict;
        utils::get_rapidjon_string(sub, "verdict", verdict, false);

        int64_t creation_time = 0;
        if (sub.HasMember("creationTimeSeconds") && sub["creationTimeSeconds"].IsInt64()) {
            creation_time = sub["creationTimeSeconds"].GetInt64();
        }
        const bool is_recent =
            creation_time > 0 &&
            (profile->updated_at - static_cast<std::time_t>(creation_time)) <= kRecentWindowSec;

        std::vector<std::string> tags;
        utils::get_rapidjon_vector_string(prob, "tags", tags);

        for (const auto& tag : tags) {
            profile->attempted_tag_counts[tag]++;
        }
        if (attempted_problems.find(problem_id) == attempted_problems.end()) {
            attempted_problems[problem_id] = {prob_rating, tags};
        }

        if (verdict == "OK") {
            if (profile->solved_ids.insert(problem_id).second) {
                if (profile->recent_solved_ids.size() < kMaxRecentSeeds) {
                    profile->recent_solved_ids.push_back(problem_id);
                }
                for (const auto& tag : tags) {
                    profile->solved_tag_counts[tag]++;
                    if (prob_rating > 0) {
                        profile->tag_solved_ratings[tag].push_back(prob_rating);
                    }
                    if (is_recent) {
                        profile->recent_tag_counts[tag]++;
                    }
                }
            }
        }
    }

    // 统计尝试过但至今未 AC 的卡壳题目及其真实难度，用于 MAP 负观测建模
    for (const auto& kv : attempted_problems) {
        if (profile->solved_ids.count(kv.first) == 0) {
            for (const auto& tag : kv.second.tags) {
                profile->failed_only_tag_counts[tag]++;
                if (kv.second.rating > 0) {
                    profile->tag_failed_ratings[tag].push_back(kv.second.rating);
                }
            }
        }
    }

    LOG(INFO) << "Cached profile for " << handle << ": solved=" << profile->solved_ids.size()
              << ", recent_seeds=" << profile->recent_solved_ids.size()
              << ", tags=" << profile->solved_tag_counts.size();
    return profile;
}

}  // namespace suggest
