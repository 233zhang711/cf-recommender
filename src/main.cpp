#include <brpc/channel.h>
#include <brpc/redis.h>
#include <brpc/restful.h>
#include <brpc/server.h>
#include <butil/logging.h>
#include <gflags/gflags.h>
#include <json2pb/pb_to_json.h>
#include <json2pb/rapidjson.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <fstream>
#include <random>
#include <sstream>
#include <unordered_set>
#include <vector>

#include "com/baseStrategy.h"
#include "com/context.h"
#include "data/cfProblems.h"
#include "data/itemSimilarity.h"
#include "data/rerankModel.h"
#include "data/userProfile.h"
#include "handler/server.h"
#include "proto/http.pb.h"
#include "util/config.h"
#include "util/jsonUtils.h"
#include "util/metricManager.h"
#include "util/timeWheel.h"

DEFINE_string(listen_ip, "0.0.0.0", "Listen IP address (use 127.0.0.1 behind Nginx in production)");
DEFINE_int32(port, 8010, "TCP Port of this server");
DEFINE_int32(idle_timeout_s, -1,
             "Connection will be closed if there is no "
             "read/write operations during the last `idle_timeout_s'");
DEFINE_string(config, "config.json", "Path to JSON config file");
DEFINE_string(certificate, "", "Certificate file path to enable SSL (empty to disable)");
DEFINE_string(private_key, "", "Private key file path to enable SSL (empty to disable)");
DEFINE_string(ciphers, "", "Cipher suite used for SSL connections");

namespace suggest {

class HttpServiceImpl : public HttpService {
public:
    HttpServiceImpl() = default;
    ~HttpServiceImpl() override = default;

    void Echo(google::protobuf::RpcController* cntl_base,
              const HttpRequest* req,
              HttpResponse*,
              google::protobuf::Closure* done) override {
        HandleFeedRequest(cntl_base, req, done, false);
    }

    void TeamFeed(google::protobuf::RpcController* cntl_base,
                  const HttpRequest* req,
                  HttpResponse*,
                  google::protobuf::Closure* done) override {
        HandleFeedRequest(cntl_base, req, done, true);
    }

    void Similar(google::protobuf::RpcController* cntl_base,
                 const HttpRequest*,
                 HttpResponse*,
                 google::protobuf::Closure* done) override {
        brpc::ClosureGuard done_guard(done);
        auto* cntl = static_cast<brpc::Controller*>(cntl_base);
        if (HandleCorsAndPreflight(cntl)) return;
        const auto t_start = std::chrono::steady_clock::now();

        const std::string body = cntl->request_attachment().to_string();
        butil::rapidjson::Document doc;
        std::string problem_id;
        std::string username;
        int rating = 1100;
        int count = 5;
        bool variant_mode = false;
        int target_rating = 0;
        int rating_tolerance = 200;
        std::vector<std::string> fallback_tags;
        std::unordered_set<std::string> exclude_ids;
        std::shared_ptr<const UserProfile> user_prof;

        if (!body.empty() && !doc.Parse(body.c_str()).HasParseError() && doc.IsObject()) {
            if (doc.HasMember("problem_id") && doc["problem_id"].IsString()) {
                problem_id = doc["problem_id"].GetString();
            }
            if (doc.HasMember("username") && doc["username"].IsString()) {
                username = doc["username"].GetString();
            }
            if (doc.HasMember("rating") && doc["rating"].IsInt() && doc["rating"].GetInt() > 0) {
                rating = std::clamp(doc["rating"].GetInt(), 800, 3500);
            }
            if (doc.HasMember("count") && doc["count"].IsInt()) {
                count = std::clamp(doc["count"].GetInt(), 1, 12);
            }
            if (doc.HasMember("variant_mode") && doc["variant_mode"].IsBool()) {
                variant_mode = doc["variant_mode"].GetBool();
            }
            if (doc.HasMember("target_rating") && doc["target_rating"].IsInt() &&
                doc["target_rating"].GetInt() > 0) {
                target_rating = std::clamp(doc["target_rating"].GetInt(), 800, 3500);
            }
            if (doc.HasMember("rating_tolerance") && doc["rating_tolerance"].IsInt()) {
                rating_tolerance = std::clamp(doc["rating_tolerance"].GetInt(), 100, 600);
            }
            if (doc.HasMember("tags") && doc["tags"].IsArray()) {
                for (butil::rapidjson::SizeType i = 0; i < doc["tags"].Size(); ++i) {
                    if (doc["tags"][i].IsString()) {
                        std::string t = doc["tags"][i].GetString();
                        if (!t.empty()) fallback_tags.push_back(std::move(t));
                    }
                }
            }
            if (doc.HasMember("exclude_ids") && doc["exclude_ids"].IsArray()) {
                for (butil::rapidjson::SizeType i = 0; i < doc["exclude_ids"].Size(); ++i) {
                    if (doc["exclude_ids"][i].IsString()) {
                        exclude_ids.insert(doc["exclude_ids"][i].GetString());
                    }
                }
            }
            user_prof = ResolveUserProfile(doc, username);
        }

        HttpResponse resp;
        resp.set_rating(rating);
        auto problems_ptr = CfProblemHandler::Get();
        auto item_sim = ItemSimilarityTable::GetSnapshot();

        if (problems_ptr && !problem_id.empty()) {
            const auto& problems = problems_ptr->GetProblems();
            std::string seed_base_title;
            std::unordered_set<std::string> seed_tags(fallback_tags.begin(), fallback_tags.end());
            int seed_idx = problems_ptr->FindIndexById(problem_id);
            if (seed_idx >= 0 && static_cast<size_t>(seed_idx) < problems.size()) {
                const auto& seed_p = *problems[static_cast<size_t>(seed_idx)];
                seed_base_title = NormalizeBaseTitle(seed_p.title());
                if (target_rating <= 0 && seed_p.rating() > 0) {
                    target_rating = seed_p.rating();
                }
                for (int t = 0; t < seed_p.tag_size(); ++t) {
                    seed_tags.insert(seed_p.tag(t));
                }
            }
            if (target_rating <= 0) target_rating = rating;

            std::unordered_set<std::string> used_ids;
            used_ids.insert(problem_id);
            std::unordered_set<std::string> used_base_titles;
            if (!seed_base_title.empty()) {
                used_base_titles.insert(seed_base_title);
            }

            auto try_append = [&](const Feed& prob, const std::string& reason_prefix) -> bool {
                if (resp.feedlist_size() >= count) return false;
                if (used_ids.count(prob.id()) > 0 || exclude_ids.count(prob.id()) > 0) return false;
                if (prob.rating() <= 0 || HasOfficialTag(prob, "*special")) return false;
                if (IsSolvedByProfile(prob, user_prof)) return false;
                const std::string base_t = NormalizeBaseTitle(prob.title());
                if (!base_t.empty() && used_base_titles.count(base_t) > 0) return false;

                used_ids.insert(prob.id());
                if (!base_t.empty()) used_base_titles.insert(base_t);
                auto* feed = resp.add_feedlist();
                feed->CopyFrom(prob);
                double prob_solve = irt::PredictSolveProb(static_cast<double>(rating),
                                                          static_cast<double>(prob.rating()));
                feed->set_solve_prob(std::round(prob_solve * 100.0) / 100.0);
                int solve_pct = static_cast<int>(std::round(prob_solve * 100.0));
                feed->set_reason(reason_prefix + " | 预计攻克率 " + std::to_string(solve_pct) + "%");
                return true;
            };

            // 1. 优先走 Item-CF 相似题倒排表（variant_mode 下优先同难度 ±tolerance 变式）
            if (item_sim) {
                auto sit = item_sim->find(problem_id);
                if (sit != item_sim->end()) {
                    for (int pass = 0; pass < (variant_mode ? 2 : 1); ++pass) {
                        for (const auto& nb : sit->second) {
                            if (resp.feedlist_size() >= count) break;
                            int idx = problems_ptr->FindIndexById(nb.problem_id);
                            if (idx < 0 || static_cast<size_t>(idx) >= problems.size()) continue;
                            const auto& prob = *problems[static_cast<size_t>(idx)];
                            if (variant_mode && pass == 0 &&
                                std::abs(prob.rating() - target_rating) > rating_tolerance) {
                                continue;
                            }
                            int sim_pct = std::clamp(static_cast<int>(std::round(nb.score * 100.0)), 1, 99);
                            std::string prefix = variant_mode
                                ? ("FSRS 变式检验 · 与 " + problem_id + " 思路相似 " + std::to_string(sim_pct) + "%")
                                : ("与 " + problem_id + " 相似度 " + std::to_string(sim_pct) + "%");
                            try_append(prob, prefix);
                        }
                    }
                }
            }

            // 2. 变式兜底：若新题尚未入相似表或同难度候选不足，按同 Tag + 同难度区间 Jaccard 重合度兜底
            if (variant_mode && resp.feedlist_size() < count && !seed_tags.empty()) {
                auto range_idxs = problems_ptr->QueryByRatingRange(
                    std::max(800, target_rating - rating_tolerance),
                    std::min(3500, target_rating + rating_tolerance));
                struct FallbackCand {
                    size_t idx;
                    double score;
                };
                std::vector<FallbackCand> cands;
                cands.reserve(range_idxs.size());
                for (size_t idx : range_idxs) {
                    if (idx >= problems.size()) continue;
                    const auto& prob = *problems[idx];
                    if (prob.rating() <= 0 || prob.id() == problem_id ||
                        used_ids.count(prob.id()) > 0 || exclude_ids.count(prob.id()) > 0) {
                        continue;
                    }
                    if (HasOfficialTag(prob, "*special") || IsSolvedByProfile(prob, user_prof)) continue;
                    int overlap = 0;
                    for (int t = 0; t < prob.tag_size(); ++t) {
                        if (seed_tags.count(prob.tag(t)) > 0) ++overlap;
                    }
                    if (overlap == 0) continue;
                    const double denom =
                        static_cast<double>(seed_tags.size() + static_cast<size_t>(prob.tag_size()) - overlap);
                    const double jaccard = denom > 0.0 ? (static_cast<double>(overlap) / denom) : 0.0;
                    const double r_prox =
                        1.0 - std::min(1.0, std::abs(prob.rating() - target_rating) /
                                                static_cast<double>(rating_tolerance + 100));
                    const double recency = std::clamp((static_cast<double>(prob.contest_id()) - 800.0) / 1400.0, 0.1, 1.0);
                    cands.push_back({idx, 0.58 * jaccard + 0.27 * r_prox + 0.15 * recency});
                }
                std::sort(cands.begin(), cands.end(),
                          [](const FallbackCand& a, const FallbackCand& b) { return a.score > b.score; });
                for (const auto& c : cands) {
                    if (resp.feedlist_size() >= count) break;
                    try_append(*problems[c.idx], "FSRS 同套路变式检验（题型与难度匹配 " + problem_id + "）");
                }
            }
        }

        std::string json_str;
        utils::pb_2_json(resp, json_str);
        utils::g_similar_latency << std::chrono::duration_cast<std::chrono::microseconds>(
                                        std::chrono::steady_clock::now() - t_start)
                                        .count();
        SendJsonResponse(cntl, json_str);
    }

    void Profile(google::protobuf::RpcController* cntl_base,
                 const HttpRequest*,
                 HttpResponse*,
                 google::protobuf::Closure* done) override {
        brpc::ClosureGuard done_guard(done);
        auto* cntl = static_cast<brpc::Controller*>(cntl_base);
        if (HandleCorsAndPreflight(cntl)) return;
        const auto t_start = std::chrono::steady_clock::now();

        const std::string body = cntl->request_attachment().to_string();
        butil::rapidjson::Document req_doc;
        std::string username;
        int rating = 1100;
        std::shared_ptr<const UserProfile> user_prof;

        if (!body.empty() && !req_doc.Parse(body.c_str()).HasParseError() && req_doc.IsObject()) {
            if (req_doc.HasMember("username") && req_doc["username"].IsString()) {
                username = req_doc["username"].GetString();
            }
            if (req_doc.HasMember("rating") && req_doc["rating"].IsInt() && req_doc["rating"].GetInt() > 0) {
                rating = std::clamp(req_doc["rating"].GetInt(), 800, 4000);
            }
            user_prof = ResolveUserProfile(req_doc, username);
        }

        static const std::vector<std::string> kCoreTags = {
            "dp", "greedy", "graphs", "trees", "data structures",
            "binary search", "math", "constructive algorithms",
            "number theory", "strings", "implementation", "sortings",
        };

        std::unordered_set<std::string> tag_set(kCoreTags.begin(), kCoreTags.end());
        if (user_prof) {
            for (const auto& kv : user_prof->solved_tag_counts) tag_set.insert(kv.first);
            for (const auto& kv : user_prof->failed_only_tag_counts) tag_set.insert(kv.first);
        }

        struct TagDiag {
            std::string tag;
            int theta = 1100;
            int static_theta = 1100;
            int momentum = 0;
            int delta = 0;
            int solved = 0;
            int attempted = 0;
            int failed_only = 0;
            int recent_30d = 0;
            bool struggled = false;
            bool is_core = false;
            std::vector<std::string> prereqs;
            int tle_count = 0;
            int early_wa_count = 0;
            int late_wa_count = 0;
            std::string dominant_error;
        };
        std::unordered_set<std::string> core_lookup(kCoreTags.begin(), kCoreTags.end());
        std::vector<TagDiag> diags;
        diags.reserve(tag_set.size());

        const std::vector<RatedObs> kEmptyObs;
        for (const auto& tag : tag_set) {
            if (tag == "*special") continue;
            TagDiag d;
            d.tag = tag;
            d.is_core = core_lookup.count(tag) > 0;
            if (user_prof) {
                auto sit = user_prof->solved_tag_counts.find(tag);
                if (sit != user_prof->solved_tag_counts.end()) d.solved = sit->second;
                auto ait = user_prof->attempted_tag_counts.find(tag);
                if (ait != user_prof->attempted_tag_counts.end()) d.attempted = ait->second;
                auto fit = user_prof->failed_only_tag_counts.find(tag);
                if (fit != user_prof->failed_only_tag_counts.end()) d.failed_only = fit->second;
                auto rit = user_prof->recent_tag_counts.find(tag);
                if (rit != user_prof->recent_tag_counts.end()) d.recent_30d = rit->second;
                auto tleit = user_prof->tag_tle_counts.find(tag);
                if (tleit != user_prof->tag_tle_counts.end()) d.tle_count = tleit->second;
                auto ewit = user_prof->tag_early_wa_counts.find(tag);
                if (ewit != user_prof->tag_early_wa_counts.end()) d.early_wa_count = ewit->second;
                auto lwit = user_prof->tag_late_wa_counts.find(tag);
                if (lwit != user_prof->tag_late_wa_counts.end()) d.late_wa_count = lwit->second;
                if (d.tle_count + d.early_wa_count + d.late_wa_count >= 3) {
                    if (d.tle_count >= d.early_wa_count && d.tle_count >= d.late_wa_count && d.tle_count >= 2) {
                        d.dominant_error = "tle";
                    } else if (d.early_wa_count >= d.late_wa_count && d.early_wa_count >= 2) {
                        d.dominant_error = "early_wa";
                    } else if (d.late_wa_count >= 2) {
                        d.dominant_error = "late_wa";
                    }
                }

                auto so_it = user_prof->tag_solved_obs.find(tag);
                auto fo_it = user_prof->tag_failed_obs.find(tag);
                const auto& so = so_it != user_prof->tag_solved_obs.end() ? so_it->second : kEmptyObs;
                const auto& fo = fo_it != user_prof->tag_failed_obs.end() ? fo_it->second : kEmptyObs;
                d.theta = static_cast<int>(
                    std::round(irt::EstimateTagAbilityMAPWeighted(so, fo, static_cast<double>(rating), true)));
                d.static_theta = static_cast<int>(
                    std::round(irt::EstimateTagAbilityMAPWeighted(so, fo, static_cast<double>(rating), false)));
                d.momentum = d.theta - d.static_theta;
            } else {
                d.theta = std::clamp(rating - 100, 800, 3500);
                d.static_theta = d.theta;
                d.momentum = 0;
            }
            d.delta = d.theta - rating;
            double pass_rate =
                d.attempted > 0 ? static_cast<double>(d.solved) / static_cast<double>(d.attempted) : 1.0;
            d.struggled =
                (d.failed_only >= 2 && pass_rate < 0.72) ||
                (d.attempted >= 5 && d.failed_only >= 1 && pass_rate < 0.45);
            d.prereqs = irt::GetPrerequisiteTags(tag);
            diags.push_back(std::move(d));
        }

        // 排序：优先薄弱/卡壳项靠前，方便前端直接高亮短板
        std::sort(diags.begin(), diags.end(), [](const TagDiag& a, const TagDiag& b) {
            if (a.struggled != b.struggled) return a.struggled > b.struggled;
            if (a.delta != b.delta) return a.delta < b.delta;
            return a.solved > b.solved;
        });

        butil::rapidjson::Document out;
        out.SetObject();
        auto& alloc = out.GetAllocator();
        out.AddMember("username", butil::rapidjson::Value(username.c_str(), alloc), alloc);
        out.AddMember("rating", rating, alloc);
        out.AddMember("total_solved",
                      user_prof ? static_cast<int>(user_prof->solved_ids.size()) : 0, alloc);
        out.AddMember("participated_contests",
                      user_prof ? static_cast<int>(user_prof->participated_contests.size()) : 0,
                      alloc);
        const double first_ac_rate =
            (user_prof && user_prof->total_solved_for_quality > 0)
                ? std::round((static_cast<double>(user_prof->first_ac_count) * 1000.0) /
                             static_cast<double>(user_prof->total_solved_for_quality)) /
                      10.0
                : 0.0;
        const double avg_wa_per_ac =
            (user_prof && user_prof->total_solved_for_quality > 0)
                ? std::round((static_cast<double>(user_prof->total_wa_before_ac) * 100.0) /
                             static_cast<double>(user_prof->total_solved_for_quality)) /
                      100.0
                : 0.0;
        out.AddMember("first_ac_rate", first_ac_rate, alloc);
        out.AddMember("avg_wa_per_ac", avg_wa_per_ac, alloc);
        butil::rapidjson::Value err_prof(butil::rapidjson::kObjectType);
        err_prof.AddMember("tle", user_prof ? user_prof->total_tle_count : 0, alloc);
        err_prof.AddMember("early_wa", user_prof ? user_prof->total_early_wa_count : 0, alloc);
        err_prof.AddMember("late_wa", user_prof ? user_prof->total_late_wa_count : 0, alloc);
        out.AddMember("error_profile", err_prof, alloc);

        butil::rapidjson::Value tags_arr(butil::rapidjson::kArrayType);
        for (const auto& d : diags) {
            butil::rapidjson::Value item(butil::rapidjson::kObjectType);
            item.AddMember("tag", butil::rapidjson::Value(d.tag.c_str(), alloc), alloc);
            item.AddMember("theta", d.theta, alloc);
            item.AddMember("static_theta", d.static_theta, alloc);
            item.AddMember("momentum", d.momentum, alloc);
            item.AddMember("delta", d.delta, alloc);
            item.AddMember("solved", d.solved, alloc);
            item.AddMember("attempted", d.attempted, alloc);
            item.AddMember("failed_only", d.failed_only, alloc);
            item.AddMember("recent_30d", d.recent_30d, alloc);
            item.AddMember("struggled", d.struggled, alloc);
            item.AddMember("is_core", d.is_core, alloc);
            item.AddMember("tle_count", d.tle_count, alloc);
            item.AddMember("early_wa_count", d.early_wa_count, alloc);
            item.AddMember("late_wa_count", d.late_wa_count, alloc);
            item.AddMember("dominant_error", butil::rapidjson::Value(d.dominant_error.c_str(), alloc), alloc);
            butil::rapidjson::Value pre_arr(butil::rapidjson::kArrayType);
            for (const auto& p : d.prereqs) {
                pre_arr.PushBack(butil::rapidjson::Value(p.c_str(), alloc), alloc);
            }
            item.AddMember("prereqs", pre_arr, alloc);
            tags_arr.PushBack(item, alloc);
        }
        out.AddMember("tags", tags_arr, alloc);

        butil::rapidjson::StringBuffer buf;
        butil::rapidjson::Writer<butil::rapidjson::StringBuffer> writer(buf);
        out.Accept(writer);
        utils::g_profile_latency << std::chrono::duration_cast<std::chrono::microseconds>(
                                        std::chrono::steady_clock::now() - t_start)
                                        .count();
        SendJsonResponse(cntl, buf.GetString());
    }

    void Upsolve(google::protobuf::RpcController* cntl_base,
                 const HttpRequest*,
                 HttpResponse*,
                 google::protobuf::Closure* done) override {
        brpc::ClosureGuard done_guard(done);
        auto* cntl = static_cast<brpc::Controller*>(cntl_base);
        if (HandleCorsAndPreflight(cntl)) return;
        const auto t_start = std::chrono::steady_clock::now();

        const std::string body = cntl->request_attachment().to_string();
        butil::rapidjson::Document doc;
        std::string username;
        int rating = 1100;
        int count = 4;
        std::string diff_mode = "moderate";
        double target_prob = 0.50;
        bool exclude_interactive = false;
        std::vector<std::string> preferred_tags;
        std::unordered_set<std::string> exclude_ids;
        std::shared_ptr<const UserProfile> user_prof;

        if (!body.empty() && !doc.Parse(body.c_str()).HasParseError() && doc.IsObject()) {
            if (doc.HasMember("username") && doc["username"].IsString()) {
                username = doc["username"].GetString();
            }
            if (doc.HasMember("rating") && doc["rating"].IsInt() && doc["rating"].GetInt() > 0) {
                rating = std::clamp(doc["rating"].GetInt(), 800, 3500);
            }
            if (doc.HasMember("count") && doc["count"].IsInt()) {
                count = std::clamp(doc["count"].GetInt(), 1, 20);
            }
            if (doc.HasMember("difficulty_mode") && doc["difficulty_mode"].IsString()) {
                diff_mode = doc["difficulty_mode"].GetString();
                if (diff_mode == "easy") target_prob = 0.72;
                else if (diff_mode == "hard") target_prob = 0.28;
                else target_prob = 0.50;
            }
            if (doc.HasMember("exclude_interactive") && doc["exclude_interactive"].IsBool()) {
                exclude_interactive = doc["exclude_interactive"].GetBool();
            }
            if (doc.HasMember("tags") && doc["tags"].IsArray()) {
                for (butil::rapidjson::SizeType i = 0; i < doc["tags"].Size(); ++i) {
                    if (doc["tags"][i].IsString()) preferred_tags.push_back(doc["tags"][i].GetString());
                }
            }
            if (doc.HasMember("exclude_ids") && doc["exclude_ids"].IsArray()) {
                for (butil::rapidjson::SizeType i = 0; i < doc["exclude_ids"].Size(); ++i) {
                    if (doc["exclude_ids"][i].IsString()) {
                        exclude_ids.insert(doc["exclude_ids"][i].GetString());
                    }
                }
            }
            user_prof = ResolveUserProfile(doc, username);
        }

        HttpResponse resp;
        resp.set_rating(rating);
        auto problems_ptr = CfProblemHandler::Get();

        if (problems_ptr && user_prof && !user_prof->participated_contests.empty()) {
            const auto& problems = problems_ptr->GetProblems();

            // 预计算分 Tag MAP-IRT 能力值
            std::unordered_map<std::string, double> tag_thetas;
            const std::vector<RatedObs> kEmptyObs;
            for (const auto& kv : user_prof->tag_solved_obs) {
                auto fit = user_prof->tag_failed_obs.find(kv.first);
                const auto& fo = fit != user_prof->tag_failed_obs.end() ? fit->second : kEmptyObs;
                tag_thetas[kv.first] =
                    irt::EstimateTagAbilityMAPWeighted(kv.second, fo, static_cast<double>(rating));
            }

            std::vector<int> contests(user_prof->participated_contests.begin(),
                                      user_prof->participated_contests.end());
            std::sort(contests.begin(), contests.end(), std::greater<int>());
            const int max_cid = contests.front();

            struct UpsolveCand {
                size_t idx = 0;
                double score = 0.0;
                double solve_prob = 0.5;
                bool attempted = false;
            };
            std::vector<UpsolveCand> cands;
            std::unordered_set<std::string> seen_ids;
            thread_local std::mt19937 rng{std::random_device{}()};
            std::uniform_real_distribution<double> jitter(0.0, 0.08);

            for (size_t ci = 0; ci < contests.size() && ci < 60; ++ci) {
                const int cid = contests[ci];
                const auto* idxs = problems_ptr->QueryByContestId(cid);
                if (!idxs) continue;
                for (size_t idx : *idxs) {
                    if (idx >= problems.size()) continue;
                    const auto& prob = *problems[idx];
                    if (prob.rating() <= 0 || !seen_ids.insert(prob.id()).second) continue;
                    if (exclude_ids.count(prob.id()) > 0) continue;
                    if (HasOfficialTag(prob, "*special")) continue;
                    if (exclude_interactive && HasOfficialTag(prob, "interactive")) continue;
                    if (IsSolvedByProfile(prob, user_prof)) continue;

                    if (!preferred_tags.empty()) {
                        bool matched = false;
                        for (const auto& pt : preferred_tags) {
                            if (HasOfficialTag(prob, pt) || HasAnalyzedTag(prob, pt)) {
                                matched = true;
                                break;
                            }
                        }
                        if (!matched) continue;
                    }

                    // 计算该题的有效能力与预计攻克率
                    double sum_theta = 0.0;
                    int matched_tags = 0;
                    for (int t = 0; t < prob.tag_size(); ++t) {
                        auto tit = tag_thetas.find(prob.tag(t));
                        if (tit != tag_thetas.end()) {
                            sum_theta += tit->second;
                            ++matched_tags;
                        }
                    }
                    double theta = matched_tags > 0 ? (sum_theta / matched_tags) : static_cast<double>(rating);
                    double sp = irt::PredictSolveProb(theta, static_cast<double>(prob.rating()));

                    // 补题综合分：攻克率贴合度 + 近期比赛加权 + 赛时尝试过未 AC 错因优先加权
                    double dp = (sp - target_prob) / 0.22;
                    double irt_fit = std::exp(-0.5 * dp * dp);
                    double recency = std::clamp(1.0 - static_cast<double>(max_cid - cid) / 800.0, 0.25, 1.0);
                    bool attempted = user_prof->attempted_ids.count(prob.id()) > 0;
                    double attempt_bonus = attempted ? 0.22 : 0.0;
                    auto vit = user_prof->attempted_problem_verdicts.find(prob.id());
                    if (vit != user_prof->attempted_problem_verdicts.end()) {
                        if (vit->second.has_tle || vit->second.has_late_wa) {
                            attempt_bonus += 0.08;
                        }
                    }

                    double total_score = 0.52 * irt_fit + 0.26 * recency + attempt_bonus + jitter(rng);
                    cands.push_back(UpsolveCand{idx, total_score, sp, attempted});
                }
            }

            std::sort(cands.begin(), cands.end(),
                      [](const UpsolveCand& a, const UpsolveCand& b) { return a.score > b.score; });

            std::unordered_set<std::string> used_base_titles;
            for (const auto& c : cands) {
                if (resp.feedlist_size() >= count) break;
                const auto& prob = *problems[c.idx];
                const std::string base_t = NormalizeBaseTitle(prob.title());
                if (!base_t.empty() && !used_base_titles.insert(base_t).second) continue;

                auto* feed = resp.add_feedlist();
                feed->CopyFrom(prob);
                feed->set_solve_prob(std::round(c.solve_prob * 100.0) / 100.0);
                int pct = static_cast<int>(std::round(c.solve_prob * 100.0));
                std::string reason = "Round #" + std::to_string(prob.contest_id()) +
                                     " 赛后补题 · 预计攻克率 " + std::to_string(pct) + "%";
                if (c.attempted) {
                    auto vit = user_prof->attempted_problem_verdicts.find(prob.id());
                    if (vit != user_prof->attempted_problem_verdicts.end()) {
                        if (vit->second.has_tle) {
                            reason += " | 赛中 TLE（重点优化复杂度与常数）";
                        } else if (vit->second.has_late_wa) {
                            reason += " | 通过 " + std::to_string(vit->second.max_passed_tests) +
                                      " 组测试后 WA（重点排查边界细节）";
                        } else if (vit->second.has_early_wa) {
                            reason += " | 前期 WA（建议重梳题意与核心思路）";
                        } else {
                            reason += " | 曾尝试未 AC，补题收益最高";
                        }
                    } else {
                        reason += " | 曾尝试未 AC，补题收益最高";
                    }
                }
                feed->set_reason(reason);
            }
        }

        std::string json_str;
        utils::pb_2_json(resp, json_str);
        utils::g_upsolve_latency << std::chrono::duration_cast<std::chrono::microseconds>(
                                        std::chrono::steady_clock::now() - t_start)
                                        .count();
        SendJsonResponse(cntl, json_str);
    }

    void Metrics(google::protobuf::RpcController* cntl_base,
                 const HttpRequest*,
                 HttpResponse*,
                 google::protobuf::Closure* done) override {
        brpc::ClosureGuard done_guard(done);
        auto* cntl = static_cast<brpc::Controller*>(cntl_base);
        if (HandleCorsAndPreflight(cntl)) return;

        auto probs = CfProblemHandler::Get();
        auto sim = ItemSimilarityTable::GetSnapshot();
        auto rmodel = RerankModel::GetSnapshot();

        double rss_mb = 0.0;
        {
            std::ifstream statm("/proc/self/statm");
            long total_pages = 0;
            long rss_pages = 0;
            if (statm >> total_pages >> rss_pages) {
                rss_mb = std::round((static_cast<double>(rss_pages) * 4096.0 / (1024.0 * 1024.0)) * 10.0) / 10.0;
            }
        }

        const int64_t cache_hits = utils::g_profile_cache_hits.get_value();
        const int64_t cache_misses = utils::g_profile_cache_misses.get_value();
        const double cache_hit_rate =
            (cache_hits + cache_misses) > 0
                ? std::round((static_cast<double>(cache_hits) * 1000.0) /
                             static_cast<double>(cache_hits + cache_misses)) /
                      10.0
                : 0.0;

        butil::rapidjson::Document out;
        out.SetObject();
        auto& alloc = out.GetAllocator();

        out.AddMember("rss_mb", rss_mb, alloc);
        out.AddMember("problem_pool_size", probs ? static_cast<int64_t>(probs->GetProblems().size()) : 0, alloc);
        out.AddMember("elo_estimated_count", probs ? static_cast<int64_t>(probs->EstimatedCount()) : 0, alloc);
        out.AddMember("problem_rcu_version", static_cast<uint64_t>(CfProblemHandler::SnapshotVersion()), alloc);
        out.AddMember("item_sim_keys", sim ? static_cast<int64_t>(sim->size()) : 0, alloc);
        out.AddMember("item_sim_rcu_version", static_cast<uint64_t>(ItemSimilarityTable::SnapshotVersion()), alloc);
        out.AddMember("rerank_model_loaded", rmodel != nullptr, alloc);
        out.AddMember("rerank_model_version",
                      butil::rapidjson::Value(rmodel ? rmodel->model_version.c_str() : "none", alloc), alloc);
        out.AddMember("rerank_model_trees", rmodel ? static_cast<int64_t>(rmodel->trees.size()) : 0, alloc);
        out.AddMember("rerank_rcu_version", static_cast<uint64_t>(RerankModel::SnapshotVersion()), alloc);

        butil::rapidjson::Value traffic(butil::rapidjson::kObjectType);
        traffic.AddMember("requests_total", utils::g_request_count.get_value(), alloc);
        traffic.AddMember("requests_1m", utils::g_request_count_minute.get_value(), alloc);
        traffic.AddMember("feeds_returned_total", utils::g_feed_returned_count.get_value(), alloc);
        traffic.AddMember("echo_qps", utils::g_echo_latency.qps(), alloc);
        traffic.AddMember("echo_p50_us", utils::g_echo_latency.latency_percentile(0.50), alloc);
        traffic.AddMember("echo_p99_us", utils::g_echo_latency.latency_percentile(0.99), alloc);
        traffic.AddMember("team_p99_us", utils::g_team_latency.latency_percentile(0.99), alloc);
        traffic.AddMember("profile_p99_us", utils::g_profile_latency.latency_percentile(0.99), alloc);
        traffic.AddMember("upsolve_p99_us", utils::g_upsolve_latency.latency_percentile(0.99), alloc);
        traffic.AddMember("similar_p99_us", utils::g_similar_latency.latency_percentile(0.99), alloc);
        out.AddMember("traffic", traffic, alloc);

        butil::rapidjson::Value channels(butil::rapidjson::kObjectType);
        channels.AddMember("bitmask_hits", utils::g_channel_bitmask_hits.get_value(), alloc);
        channels.AddMember("item_cf_hits", utils::g_channel_itemcf_hits.get_value(), alloc);
        channels.AddMember("fallback_hits", utils::g_channel_fallback_hits.get_value(), alloc);
        channels.AddMember("rerank_model_calls", utils::g_rerank_model_calls.get_value(), alloc);
        channels.AddMember("ab_bucket_a", utils::g_ab_bucket_a_calls.get_value(), alloc);
        channels.AddMember("ab_bucket_b", utils::g_ab_bucket_b_calls.get_value(), alloc);
        out.AddMember("channels", channels, alloc);

        butil::rapidjson::Value cache_obj(butil::rapidjson::kObjectType);
        cache_obj.AddMember("profile_entries", static_cast<int64_t>(UserProfileCache::Instance().CacheSize()), alloc);
        cache_obj.AddMember("hits", cache_hits, alloc);
        cache_obj.AddMember("misses", cache_misses, alloc);
        cache_obj.AddMember("hit_rate_pct", cache_hit_rate, alloc);
        cache_obj.AddMember("singleflight_coalesced", utils::g_profile_singleflight_coalesced.get_value(), alloc);
        cache_obj.AddMember("cf_api_errors", utils::g_cf_api_errors.get_value(), alloc);
        out.AddMember("cache", cache_obj, alloc);

        butil::rapidjson::StringBuffer buf;
        butil::rapidjson::Writer<butil::rapidjson::StringBuffer> writer(buf);
        out.Accept(writer);
        SendJsonResponse(cntl, buf.GetString());
    }

private:
    static bool HandleCorsAndPreflight(brpc::Controller* cntl) {
        cntl->http_response().SetHeader("Access-Control-Allow-Origin", "*");
        cntl->http_response().SetHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
        cntl->http_response().SetHeader("Access-Control-Allow-Headers", "Content-Type");
        if (cntl->http_request().method() == brpc::HTTP_METHOD_OPTIONS) {
            cntl->http_response().set_status_code(brpc::HTTP_STATUS_NO_CONTENT);
            return true;
        }
        return false;
    }

    static void SendJsonResponse(brpc::Controller* cntl, const std::string& json_str) {
        cntl->http_response().set_content_type("application/json; charset=utf-8");
        butil::IOBufBuilder os;
        os << json_str;
        os.move_to(cntl->response_attachment());
    }

    static bool HasOfficialTag(const Feed& prob, const std::string& tag) {
        for (int i = 0; i < prob.tag_size(); ++i) {
            if (prob.tag(i) == tag) return true;
        }
        return false;
    }

    static bool HasAnalyzedTag(const Feed& prob, const std::string& tag) {
        for (int i = 0; i < prob.analyzed_tag_size(); ++i) {
            if (prob.analyzed_tag(i) == tag) return true;
        }
        return false;
    }

    static std::shared_ptr<const UserProfile> ResolveUserProfile(
        const butil::rapidjson::Document& doc, const std::string& username) {
        if (doc.HasMember("client_profile") && doc["client_profile"].IsObject()) {
            auto cp = ParseClientProfileJson(doc["client_profile"], username);
            if (cp && !cp->handle.empty()) {
                UserProfileCache::Instance().PutExternalProfile(cp->handle, cp);
                return cp;
            }
        }
        if (!username.empty()) {
            return UserProfileCache::Instance().GetUserProfile(username);
        }
        return nullptr;
    }

    static bool IsSolvedByProfile(const Feed& prob, const std::shared_ptr<const UserProfile>& prof) {
        if (!prof) return false;
        if (prof->solved_ids.count(prob.id()) > 0) return true;
        const std::string exact_t = NormalizeExactTitle(prob.title());
        if (!exact_t.empty() && prof->solved_exact_titles.count(exact_t) > 0) return true;
        const std::string base_t = NormalizeBaseTitle(prob.title());
        if (!base_t.empty()) {
            auto it = prof->solved_base_title_max_rating.find(base_t);
            if (it != prof->solved_base_title_max_rating.end() &&
                (it->second == 0 || it->second >= prob.rating())) {
                return true;
            }
        }
        return false;
    }

    void HandleFeedRequest(google::protobuf::RpcController* cntl_base,
                           const HttpRequest* req,
                           google::protobuf::Closure* done,
                           bool is_team_mode) {
        brpc::ClosureGuard done_guard(done);
        auto* cntl = static_cast<brpc::Controller*>(cntl_base);
        if (HandleCorsAndPreflight(cntl)) return;
        const auto t_start = std::chrono::steady_clock::now();

        HttpResponse resp;
        Context ctx(req, &resp, is_team_mode);
        ctx.query = cntl->request_attachment().to_string();

        SuggestServer server;
        server.Init(&ctx);
        server.Exec(&ctx);

        std::string json_str;
        utils::pb_2_json(resp, json_str);
        const int64_t elapsed_us = std::chrono::duration_cast<std::chrono::microseconds>(
                                       std::chrono::steady_clock::now() - t_start)
                                       .count();
        if (is_team_mode) {
            utils::g_team_latency << elapsed_us;
        } else {
            utils::g_echo_latency << elapsed_us;
        }
        SendJsonResponse(cntl, json_str);
    }
};

}  // namespace suggest

int main(int argc, char* argv[]) {
    GFLAGS_NAMESPACE::ParseCommandLineFlags(&argc, &argv, true);

    // 1. 加载全局配置
    suggest::Config::Instance().Load(FLAGS_config);

    // 2. 初始化 CF API 客户端
    suggest::CfClient::Init();

    // 3. 立即加载一次题库缓存、离线相似题倒排表与轻量精排模型
    suggest::CfProblemHandler::Load();
    suggest::ItemSimilarityTable::Load(suggest::Config::Instance().item_sim_file_path());
    suggest::RerankModel::Load(suggest::Config::Instance().rerank_model_file_path());

    // 4. 启动时间轮异步定时刷新：2 小时刷题库 + 10 分钟清过期画像 + 30 分钟检测相似表与精排模型文件变更零停机 RCU 热重载
    TimeWheel time_wheel;
    time_wheel.initTimeWheel(1000, 1440);  // 1 秒步长，最大周期 24 小时
    time_wheel.createTimingEvent(suggest::Config::Instance().refresh_interval_ms(),
                                 suggest::CfProblemHandler::ForceRefresh, false);
    time_wheel.createTimingEvent(600000, suggest::UserProfileCache::SweepExpiredStatic, false);
    time_wheel.createTimingEvent(1800000, suggest::ItemSimilarityTable::ReloadIfChangedStatic, false);
    time_wheel.createTimingEvent(1800000, suggest::RerankModel::ReloadIfChangedStatic, false);

    // 5. 启动 brpc HTTP 服务
    brpc::Server server;
    suggest::HttpServiceImpl http_svc;

    if (server.AddService(&http_svc, brpc::SERVER_DOESNT_OWN_SERVICE) != 0) {
        LOG(ERROR) << "Fail to add http_svc";
        return -1;
    }

    brpc::ServerOptions options;
    options.idle_timeout_sec = FLAGS_idle_timeout_s;
    if (!FLAGS_certificate.empty() && !FLAGS_private_key.empty()) {
        options.mutable_ssl_options()->default_cert.certificate = FLAGS_certificate;
        options.mutable_ssl_options()->default_cert.private_key = FLAGS_private_key;
        options.mutable_ssl_options()->ciphers = FLAGS_ciphers;
    }

    std::string listen_endpoint = FLAGS_listen_ip + ":" + std::to_string(FLAGS_port);
    if (server.Start(listen_endpoint.c_str(), &options) != 0) {
        LOG(ERROR) << "Fail to start HttpServer on " << listen_endpoint;
        return -1;
    }

    server.RunUntilAskedToQuit();
    time_wheel.stop();
    return 0;
}
