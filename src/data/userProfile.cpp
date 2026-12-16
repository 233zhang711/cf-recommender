#include "data/userProfile.h"

#include <butil/logging.h>
#include <json2pb/rapidjson.h>
#ifdef __GLIBC__
#include <malloc.h>
#endif

#include <algorithm>
#include <cctype>
#include <cmath>
#include <unordered_map>
#include <utility>
#include <vector>

#include "client/cfClient.h"
#include "util/config.h"
#include "util/jsonUtils.h"

namespace suggest {

std::string ToLowerAscii(const std::string& s) {
    std::string out;
    out.reserve(s.size());
    for (unsigned char c : s) {
        out.push_back(static_cast<char>(std::tolower(c)));
    }
    return out;
}

std::string NormalizeExactTitle(const std::string& title) {
    std::string out;
    out.reserve(title.size());
    bool prev_space = true;
    for (unsigned char c : title) {
        if (std::isspace(c)) {
            if (!prev_space) {
                out.push_back(' ');
                prev_space = true;
            }
        } else {
            out.push_back(static_cast<char>(std::tolower(c)));
            prev_space = false;
        }
    }
    if (!out.empty() && out.back() == ' ') {
        out.pop_back();
    }
    return out;
}

std::string NormalizeBaseTitle(const std::string& title) {
    std::string s = NormalizeExactTitle(title);
    if (s.empty()) {
        return s;
    }

    // 剥离尾部括号里的版本标识，如 "(easy version)", "(hard version)", "(medium)", "(div. 1)", "(simplified)"
    if (s.back() == ')') {
        size_t lparen = s.rfind('(');
        if (lparen != std::string::npos && lparen > 0) {
            std::string inside = s.substr(lparen + 1, s.size() - lparen - 2);
            if (inside.find("version") != std::string::npos || inside == "easy" ||
                inside == "medium" || inside == "hard" || inside == "extreme" ||
                inside == "simplified" || inside.find("div.") != std::string::npos ||
                inside.find("part ") != std::string::npos) {
                s = s.substr(0, lparen);
                while (!s.empty() && (s.back() == ' ' || s.back() == '-' || s.back() == ':')) {
                    s.pop_back();
                }
            }
        }
    }
    return s;
}

std::shared_ptr<UserProfile> ParseClientProfileJson(const butil::rapidjson::Value& obj,
                                                    const std::string& fallback_handle) {
    if (!obj.IsObject()) {
        return nullptr;
    }
    auto prof = std::make_shared<UserProfile>();
    prof->handle = fallback_handle;
    if (obj.HasMember("handle") && obj["handle"].IsString()) {
        std::string h = obj["handle"].GetString();
        if (!h.empty()) {
            prof->handle = std::move(h);
        }
    }
    prof->updated_at = std::time(nullptr);

    if (obj.HasMember("solved_ids") && obj["solved_ids"].IsArray()) {
        const auto& arr = obj["solved_ids"];
        for (butil::rapidjson::SizeType i = 0; i < arr.Size(); ++i) {
            if (arr[i].IsString()) prof->solved_ids.insert(arr[i].GetString());
        }
    }
    if (obj.HasMember("attempted_ids") && obj["attempted_ids"].IsArray()) {
        const auto& arr = obj["attempted_ids"];
        for (butil::rapidjson::SizeType i = 0; i < arr.Size(); ++i) {
            if (arr[i].IsString()) prof->attempted_ids.insert(arr[i].GetString());
        }
    }
    if (obj.HasMember("participated_contests") && obj["participated_contests"].IsArray()) {
        const auto& arr = obj["participated_contests"];
        for (butil::rapidjson::SizeType i = 0; i < arr.Size(); ++i) {
            if (arr[i].IsInt() && arr[i].GetInt() > 0) {
                prof->participated_contests.insert(arr[i].GetInt());
            }
        }
    }
    if (obj.HasMember("solved_exact_titles") && obj["solved_exact_titles"].IsArray()) {
        const auto& arr = obj["solved_exact_titles"];
        for (butil::rapidjson::SizeType i = 0; i < arr.Size(); ++i) {
            if (arr[i].IsString()) {
                prof->solved_exact_titles.insert(NormalizeExactTitle(arr[i].GetString()));
            }
        }
    }
    if (obj.HasMember("solved_base_title_max_rating") &&
        obj["solved_base_title_max_rating"].IsObject()) {
        const auto& m = obj["solved_base_title_max_rating"];
        for (auto it = m.MemberBegin(); it != m.MemberEnd(); ++it) {
            if (it->value.IsInt()) {
                prof->solved_base_title_max_rating[NormalizeBaseTitle(it->name.GetString())] =
                    it->value.GetInt();
            }
        }
    }
    if (obj.HasMember("recent_solved_ids") && obj["recent_solved_ids"].IsArray()) {
        const auto& arr = obj["recent_solved_ids"];
        for (butil::rapidjson::SizeType i = 0; i < arr.Size() && i < 15; ++i) {
            if (arr[i].IsString()) prof->recent_solved_ids.push_back(arr[i].GetString());
        }
    }

    auto parse_int_map = [&](const char* key, std::unordered_map<std::string, int>& dst) {
        if (obj.HasMember(key) && obj[key].IsObject()) {
            const auto& m = obj[key];
            for (auto it = m.MemberBegin(); it != m.MemberEnd(); ++it) {
                if (it->value.IsInt()) dst[it->name.GetString()] = it->value.GetInt();
            }
        }
    };
    parse_int_map("solved_tag_counts", prof->solved_tag_counts);
    parse_int_map("attempted_tag_counts", prof->attempted_tag_counts);
    parse_int_map("failed_only_tag_counts", prof->failed_only_tag_counts);
    parse_int_map("recent_tag_counts", prof->recent_tag_counts);

    auto parse_obs_map = [&](const char* key,
                             std::unordered_map<std::string, std::vector<RatedObs>>& dst_obs) {
        if (!obj.HasMember(key) || !obj[key].IsObject()) return;
        const auto& m = obj[key];
        for (auto it = m.MemberBegin(); it != m.MemberEnd(); ++it) {
            if (!it->value.IsArray()) continue;
            auto& ovec = dst_obs[it->name.GetString()];
            ovec.reserve(it->value.Size());
            for (butil::rapidjson::SizeType i = 0; i < it->value.Size(); ++i) {
                const auto& elem = it->value[i];
                if (elem.IsArray() && elem.Size() >= 2 && elem[0].IsInt() && elem[1].IsNumber()) {
                    int r = elem[0].GetInt();
                    double w = std::clamp(elem[1].GetDouble(), 0.05, 1.0);
                    if (r > 0) {
                        ovec.push_back(RatedObs{r, w});
                    }
                } else if (elem.IsInt()) {
                    int r = elem.GetInt();
                    if (r > 0) {
                        ovec.push_back(RatedObs{r, 1.0});
                    }
                }
            }
        }
    };
    parse_obs_map("tag_solved_obs", prof->tag_solved_obs);
    parse_obs_map("tag_failed_obs", prof->tag_failed_obs);

    return prof;
}

namespace irt {

double EstimateTagAbilityMAPWeighted(const std::vector<RatedObs>& solved_obs,
                                     const std::vector<RatedObs>& failed_obs,
                                     double global_rating) {
    if (solved_obs.empty() && failed_obs.empty()) {
        // 未练过的 tag 从略低于全局水平起步，避免冷启动劝退
        return std::clamp(global_rating - 100.0, 800.0, 4000.0);
    }

    // 针对 OJ “只交有把握的题”导致的纯正样本漂移，按加权 80 分位添加软上界伪负观测
    std::vector<std::pair<double, double>> pseudo_fails;
    if (!solved_obs.empty()) {
        std::vector<RatedObs> sorted;
        sorted.reserve(solved_obs.size());
        double total_w = 0.0;
        for (const auto& obs : solved_obs) {
            if (obs.rating > 0 && obs.weight > 0.0) {
                sorted.push_back(obs);
                total_w += obs.weight;
            }
        }
        if (!sorted.empty() && total_w > 0.0) {
            std::sort(sorted.begin(), sorted.end(),
                      [](const RatedObs& a, const RatedObs& b) { return a.rating < b.rating; });
            double acc = 0.0;
            double p80 = static_cast<double>(sorted.back().rating);
            for (const auto& obs : sorted) {
                acc += obs.weight;
                if (acc >= 0.8 * total_w) {
                    p80 = static_cast<double>(obs.rating);
                    break;
                }
            }
            pseudo_fails.emplace_back(p80 + 200.0, 1.0);
            if (sorted.size() >= 5 && failed_obs.empty()) {
                pseudo_fails.emplace_back(p80 + 300.0, 0.5);
            }
        }
    }

    // 高斯先验 N(global_rating, sigma^2)，防止全对/全错时 MLE 发散到无穷
    constexpr double kPriorSigma = 280.0;
    constexpr double kInvVar = 1.0 / (kPriorSigma * kPriorSigma);
    constexpr double kAlpha2 = kCfEloAlpha * kCfEloAlpha;

    double theta = std::clamp(global_rating, 800.0, 4000.0);
    for (int iter = 0; iter < 15; ++iter) {
        double grad = -(theta - global_rating) * kInvVar;
        double hess = -kInvVar;  // 严格小于 0（严格凹函数）

        for (const auto& obs : solved_obs) {
            if (obs.rating <= 0 || obs.weight <= 0.0) continue;
            const double p = PredictSolveProb(theta, static_cast<double>(obs.rating));
            grad += obs.weight * kCfEloAlpha * (1.0 - p);
            hess -= obs.weight * kAlpha2 * p * (1.0 - p);
        }
        for (const auto& obs : failed_obs) {
            if (obs.rating <= 0 || obs.weight <= 0.0) continue;
            const double p = PredictSolveProb(theta, static_cast<double>(obs.rating));
            grad -= obs.weight * kCfEloAlpha * p;
            hess -= obs.weight * kAlpha2 * p * (1.0 - p);
        }
        for (const auto& pf : pseudo_fails) {
            const double p = PredictSolveProb(theta, pf.first);
            grad -= pf.second * kCfEloAlpha * p;
            hess -= pf.second * kAlpha2 * p * (1.0 - p);
        }

        const double step = grad / hess;  // hess < 0，故 theta - step 沿梯度上升
        theta = std::clamp(theta - step, 800.0, 4000.0);
        if (std::abs(step) < 1e-2) {
            break;
        }
    }

    return theta;
}

double EstimateTagAbilityMAP(const std::vector<int>& solved_ratings,
                             const std::vector<int>& failed_ratings,
                             double global_rating) {
    std::vector<RatedObs> solved_obs;
    solved_obs.reserve(solved_ratings.size());
    for (int r : solved_ratings) {
        if (r > 0) solved_obs.push_back(RatedObs{r, 1.0});
    }
    std::vector<RatedObs> failed_obs;
    failed_obs.reserve(failed_ratings.size());
    for (int r : failed_ratings) {
        if (r > 0) failed_obs.push_back(RatedObs{r, 1.0});
    }
    return EstimateTagAbilityMAPWeighted(solved_obs, failed_obs, global_rating);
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

size_t UserProfileCache::EvictExpiredLocked(std::time_t now) {
    const int ttl = std::max(60, Config::Instance().user_cache_ttl_sec());
    // 保留 3*TTL（至少 30 分钟）供上游故障降级，超过即主动淘汰释放堆内存
    const std::time_t expire_horizon = std::max<std::time_t>(static_cast<std::time_t>(ttl) * 3, 1800);
    size_t evicted = 0;
    for (auto it = lru_order_.rbegin(); it != lru_order_.rend();) {
        auto map_it = cache_.find(*it);
        if (map_it == cache_.end() || !map_it->second.profile ||
            (now - map_it->second.profile->updated_at) > expire_horizon) {
            if (map_it != cache_.end()) {
                cache_.erase(map_it);
            }
            auto fwd = std::next(it).base();
            fwd = lru_order_.erase(fwd);
            it = std::make_reverse_iterator(fwd);
            ++evicted;
        } else {
            // LRU 尾部未过期时停止扫描
            break;
        }
    }
    return evicted;
}

size_t UserProfileCache::SweepExpired() {
    size_t evicted = 0;
    size_t remaining = 0;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        evicted = EvictExpiredLocked(std::time(nullptr));
        remaining = cache_.size();
    }
    if (evicted > 0) {
#ifdef __GLIBC__
        malloc_trim(0);
#endif
        LOG(INFO) << "UserProfileCache swept " << evicted << " expired entries, remaining=" << remaining;
    }
    return evicted;
}

void UserProfileCache::InsertLocked(const std::string& cache_key,
                                    std::shared_ptr<UserProfile> profile) {
    const size_t limit = Config::Instance().user_cache_max_entries();
    max_entries_ = limit > 0 ? limit : kDefaultMaxEntries;

    auto it = cache_.find(cache_key);
    if (it != cache_.end()) {
        lru_order_.splice(lru_order_.begin(), lru_order_, it->second.lru_it);
        it->second.profile = std::move(profile);
        return;
    }

    lru_order_.push_front(cache_key);
    cache_[cache_key] = CacheEntry{std::move(profile), lru_order_.begin()};

    while (cache_.size() > max_entries_ && !lru_order_.empty()) {
        const std::string& victim = lru_order_.back();
        cache_.erase(victim);
        lru_order_.pop_back();
    }
}

void UserProfileCache::PutExternalProfile(const std::string& handle,
                                          std::shared_ptr<UserProfile> profile) {
    if (handle.empty() || !profile) {
        return;
    }
    if (profile->updated_at == 0) {
        profile->updated_at = std::time(nullptr);
    }
    const std::string cache_key = ToLowerAscii(handle);
    std::lock_guard<std::mutex> lock(mutex_);
    InsertLocked(cache_key, std::move(profile));
}

std::shared_ptr<const UserProfile> UserProfileCache::GetUserProfile(const std::string& handle) {
    if (handle.empty()) {
        return nullptr;
    }

    const std::string cache_key = ToLowerAscii(handle);
    const std::time_t now = std::time(nullptr);
    const int ttl = Config::Instance().user_cache_ttl_sec();

    std::shared_ptr<UserProfile> stale_entry;
    std::shared_ptr<InFlightCall> call;
    bool is_leader = false;

    {
        std::lock_guard<std::mutex> lock(mutex_);
        auto it = cache_.find(cache_key);
        if (it != cache_.end()) {
            if (ttl > 0 && (now - it->second.profile->updated_at) < ttl) {
                lru_order_.splice(lru_order_.begin(), lru_order_, it->second.lru_it);
                return it->second.profile;
            }
            stale_entry = it->second.profile;
        }

        // Singleflight：同 handle 并发未命中时只放行 1 个请求去拉 CF，其余线程复用结果
        auto fit = in_flight_.find(cache_key);
        if (fit != in_flight_.end()) {
            call = fit->second;
        } else {
            call = std::make_shared<InFlightCall>();
            in_flight_[cache_key] = call;
            is_leader = true;
        }
    }

    if (!is_leader) {
        std::unique_lock<std::mutex> lk(call->mu);
        call->cv.wait(lk, [&]() { return call->done; });
        return call->result ? call->result : stale_entry;
    }

    auto fresh = FetchFromCodeforces(handle);
    {
        std::lock_guard<std::mutex> lock(mutex_);
        if (fresh) {
            InsertLocked(cache_key, fresh);
        }
        in_flight_.erase(cache_key);
    }
    {
        std::lock_guard<std::mutex> lk(call->mu);
        call->result = fresh;
        call->done = true;
    }
    call->cv.notify_all();

    // API 失败时优雅降级到旧缓存
    return fresh ? fresh : stale_entry;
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
    constexpr double kHalfLifeDays = 180.0;
    constexpr double kMinDecayWeight = 0.25;
    constexpr size_t kMaxRecentSeeds = 15;

    auto compute_recency_weight = [&](int64_t creation_time) -> double {
        if (creation_time <= 0) return 0.7;
        double age_days =
            std::max(0.0, static_cast<double>(profile->updated_at - static_cast<std::time_t>(creation_time)) / 86400.0);
        return std::max(kMinDecayWeight, std::exp(-std::log(2.0) * age_days / kHalfLifeDays));
    };

    struct AttemptedMeta {
        int rating = 0;
        double latest_weight = 1.0;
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

        std::string prob_name;
        utils::get_rapidjon_string(prob, "name", prob_name, false);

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
        const double obs_weight = compute_recency_weight(creation_time);

        std::vector<std::string> tags;
        utils::get_rapidjon_vector_string(prob, "tags", tags);

        // 记录正式/虚拟参赛场次，供 Upsolve 赛后补题模式使用
        if (sub.HasMember("author") && sub["author"].IsObject()) {
            std::string ptype;
            if (utils::get_rapidjon_string(sub["author"], "participantType", ptype, false)) {
                if (ptype == "CONTESTANT" || ptype == "VIRTUAL" ||
                    ptype == "OUT_OF_COMPETITION") {
                    profile->participated_contests.insert(contest_id);
                }
            }
        }

        // submissions 按时间倒序，首次见到该题即为最近一次提交
        profile->attempted_ids.insert(problem_id);
        if (attempted_problems.find(problem_id) == attempted_problems.end()) {
            attempted_problems[problem_id] = {prob_rating, obs_weight, tags};
        }

        if (verdict == "OK") {
            if (profile->solved_ids.insert(problem_id).second) {
                if (!prob_name.empty()) {
                    const std::string exact_title = NormalizeExactTitle(prob_name);
                    if (!exact_title.empty()) {
                        profile->solved_exact_titles.insert(exact_title);
                    }
                    const std::string base_title = NormalizeBaseTitle(prob_name);
                    if (!base_title.empty()) {
                        auto it = profile->solved_base_title_max_rating.find(base_title);
                        if (it == profile->solved_base_title_max_rating.end()) {
                            profile->solved_base_title_max_rating[base_title] = prob_rating;
                        } else if (prob_rating > it->second) {
                            it->second = prob_rating;
                        }
                    }
                }
                if (profile->recent_solved_ids.size() < kMaxRecentSeeds) {
                    profile->recent_solved_ids.push_back(problem_id);
                }
                for (const auto& tag : tags) {
                    profile->solved_tag_counts[tag]++;
                    if (prob_rating > 0) {
                        profile->tag_solved_obs[tag].push_back(RatedObs{prob_rating, obs_weight});
                    }
                    if (is_recent) {
                        profile->recent_tag_counts[tag]++;
                    }
                }
            }
        }
    }

    // 按去重题数统计 attempted_tag_counts 与尝试未 AC 的卡壳题目，避免多次 WA 后 AC 被误判为卡壳
    for (const auto& kv : attempted_problems) {
        for (const auto& tag : kv.second.tags) {
            profile->attempted_tag_counts[tag]++;
        }
        if (profile->solved_ids.count(kv.first) == 0) {
            for (const auto& tag : kv.second.tags) {
                profile->failed_only_tag_counts[tag]++;
                if (kv.second.rating > 0) {
                    profile->tag_failed_obs[tag].push_back(
                        RatedObs{kv.second.rating, kv.second.latest_weight});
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
