#include <bthread/bthread.h>
#include <butil/logging.h>
#include <json2pb/rapidjson.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <iomanip>
#include <sstream>
#include <unordered_set>
#include <vector>

#include "com/context.h"
#include "constant/status.h"
#include "data/userProfile.h"
#include "strategy/strategy.h"
#include "util/metricManager.h"

namespace suggest {

base::Status RecallProcessor::Exec(Context* ctx) {
    if (ctx == nullptr || !ctx->cf_problems) {
        LOG(ERROR) << "RecallProcessor: null context or problem cache not loaded";
        return base::EARLY_RETURN;
    }

    // 默认参数（团队模式默认推荐 6 题、偏重进阶梯度）
    ctx->rating = 1100;
    ctx->count = ctx->is_team_mode ? 6 : 4;
    ctx->difficulty_mode = "moderate";
    ctx->target_solve_prob = 0.55;
    ctx->min_rating_offset = ctx->is_team_mode ? -200 : -300;
    ctx->max_rating_offset = ctx->is_team_mode ? 400 : 300;
    ctx->has_custom_offsets = false;
    ctx->include_analyzed_tags = true;
    ctx->exclude_special = true;
    ctx->exclude_interactive = false;
    ctx->min_contest_id = 0;

    bool has_explicit_rating = false;
    std::unordered_map<std::string, std::shared_ptr<UserProfile>> client_profiles_by_lower;

    if (!ctx->query.empty()) {
        butil::rapidjson::Document query_doc;
        if (query_doc.Parse(ctx->query.c_str()).HasParseError() || !query_doc.IsObject()) {
            LOG(WARNING) << "Failed to parse query JSON, using default parameters";
        } else {
            if (query_doc.HasMember("rating") && query_doc["rating"].IsInt()) {
                int r = query_doc["rating"].GetInt();
                if (r > 0) {
                    ctx->rating = r;
                    has_explicit_rating = true;
                }
            }
            if (query_doc.HasMember("username") && query_doc["username"].IsString()) {
                ctx->username = query_doc["username"].GetString();
            }
            if (query_doc.HasMember("count") && query_doc["count"].IsInt()) {
                ctx->count = std::clamp(query_doc["count"].GetInt(), 1, 20);
            }
            if (query_doc.HasMember("difficulty_mode") && query_doc["difficulty_mode"].IsString()) {
                std::string mode = query_doc["difficulty_mode"].GetString();
                if (mode == "easy") {
                    ctx->difficulty_mode = "easy";
                    ctx->target_solve_prob = 0.75;
                    ctx->min_rating_offset = -500;
                    ctx->max_rating_offset = 100;
                } else if (mode == "hard") {
                    ctx->difficulty_mode = "hard";
                    ctx->target_solve_prob = 0.30;
                    ctx->min_rating_offset = -100;
                    ctx->max_rating_offset = 500;
                } else {
                    ctx->difficulty_mode = "moderate";
                    ctx->target_solve_prob = 0.55;
                }
            }
            if (query_doc.HasMember("min_offset") && query_doc["min_offset"].IsInt()) {
                ctx->min_rating_offset = std::clamp(query_doc["min_offset"].GetInt(), -1500, 1500);
                ctx->has_custom_offsets = true;
            }
            if (query_doc.HasMember("max_offset") && query_doc["max_offset"].IsInt()) {
                ctx->max_rating_offset = std::clamp(query_doc["max_offset"].GetInt(), -1500, 1500);
                ctx->has_custom_offsets = true;
            }
            if (ctx->min_rating_offset > ctx->max_rating_offset) {
                std::swap(ctx->min_rating_offset, ctx->max_rating_offset);
            }
            if (query_doc.HasMember("use_analyzed_tags") && query_doc["use_analyzed_tags"].IsBool()) {
                ctx->include_analyzed_tags = query_doc["use_analyzed_tags"].GetBool();
            }
            if (query_doc.HasMember("exclude_special") && query_doc["exclude_special"].IsBool()) {
                ctx->exclude_special = query_doc["exclude_special"].GetBool();
            }
            if (query_doc.HasMember("exclude_interactive") && query_doc["exclude_interactive"].IsBool()) {
                ctx->exclude_interactive = query_doc["exclude_interactive"].GetBool();
            }
            if (query_doc.HasMember("min_contest_id") && query_doc["min_contest_id"].IsInt()) {
                ctx->min_contest_id = std::max(0, query_doc["min_contest_id"].GetInt());
            }
            if (query_doc.HasMember("exclude_ids") && query_doc["exclude_ids"].IsArray()) {
                const auto& ex_arr = query_doc["exclude_ids"];
                for (butil::rapidjson::SizeType i = 0; i < ex_arr.Size(); ++i) {
                    if (ex_arr[i].IsString()) {
                        std::string pid = ex_arr[i].GetString();
                        if (!pid.empty()) {
                            ctx->excluded_problem_ids.insert(std::move(pid));
                        }
                    }
                }
            }
            // 站内反馈闭环：支持传入近期跳过题（负反馈统计 tag）与待补收藏题（温和提权提醒）
            if (query_doc.HasMember("skipped_ids") && query_doc["skipped_ids"].IsArray()) {
                const auto& sk_arr = query_doc["skipped_ids"];
                const auto& all_probs = ctx->cf_problems->GetProblems();
                for (butil::rapidjson::SizeType i = 0; i < sk_arr.Size() && i < 200; ++i) {
                    if (!sk_arr[i].IsString()) continue;
                    std::string pid = sk_arr[i].GetString();
                    if (pid.empty()) continue;
                    int idx = ctx->cf_problems->FindIndexById(pid);
                    if (idx >= 0 && static_cast<size_t>(idx) < all_probs.size()) {
                        const auto& sp = *all_probs[static_cast<size_t>(idx)];
                        for (int t = 0; t < sp.tag_size(); ++t) {
                            ctx->skipped_tag_counts[sp.tag(t)]++;
                        }
                    }
                    ctx->excluded_problem_ids.insert(std::move(pid));
                }
            }
            if (query_doc.HasMember("bookmark_ids") && query_doc["bookmark_ids"].IsArray()) {
                const auto& bm_arr = query_doc["bookmark_ids"];
                for (butil::rapidjson::SizeType i = 0; i < bm_arr.Size() && i < 100; ++i) {
                    if (bm_arr[i].IsString()) {
                        std::string pid = bm_arr[i].GetString();
                        if (!pid.empty()) {
                            ctx->bookmark_problem_ids.insert(std::move(pid));
                        }
                    }
                }
            }

            // 在线 A/B 实验分桶：支持显式指定 experiment_bucket ("A"/"B") 或按用户名确定性 FNV-1a 哈希分桶
            if (query_doc.HasMember("experiment_bucket") && query_doc["experiment_bucket"].IsString()) {
                std::string eb = query_doc["experiment_bucket"].GetString();
                if (eb == "A" || eb == "a" || eb == "control") {
                    ctx->experiment_bucket = "A";
                } else if (eb == "B" || eb == "b" || eb == "treatment") {
                    ctx->experiment_bucket = "B";
                }
            } else if (!ctx->username.empty()) {
                std::string key = ToLowerAscii(ctx->username) + ":" + ctx->experiment_id;
                uint64_t h = 14695981039346656037ULL;
                for (unsigned char c : key) {
                    h ^= static_cast<uint64_t>(c);
                    h *= 1099511628211ULL;
                }
                ctx->experiment_bucket = ((h & 1ULL) == 0ULL) ? "B" : "A";
            } else {
                ctx->experiment_bucket = "B";
            }
            ctx->use_dynamic_irt = (ctx->experiment_bucket != "A");
            ctx->use_station_feedback = (ctx->experiment_bucket != "A");
            ctx->use_rerank_model = (ctx->experiment_bucket != "A");
            if (ctx->experiment_bucket == "A") {
                utils::g_ab_bucket_a_calls << 1;
            } else {
                utils::g_ab_bucket_b_calls << 1;
            }
            if (query_doc.HasMember("deterministic") && query_doc["deterministic"].IsBool()) {
                ctx->deterministic_sort = query_doc["deterministic"].GetBool();
            }

            // 生成全局唯一推荐请求 ID（供前端曝光/点击/7日AC 延迟归因串联）
            {
                static std::atomic<uint64_t> req_seq{0};
                const uint64_t seq = ++req_seq;
                const uint64_t ms = static_cast<uint64_t>(
                    std::chrono::duration_cast<std::chrono::milliseconds>(
                        std::chrono::system_clock::now().time_since_epoch())
                        .count());
                std::ostringstream oss;
                oss << "req_" << std::hex << ms << "_" << (seq & 0xfffffULL);
                ctx->request_id = oss.str();
            }

            // 解析团队成员列表
            const char* team_key = query_doc.HasMember("handles") ? "handles" : "usernames";
            if (query_doc.HasMember(team_key) && query_doc[team_key].IsArray()) {
                const auto& arr = query_doc[team_key];
                for (butil::rapidjson::SizeType i = 0; i < arr.Size(); ++i) {
                    if (arr[i].IsString()) {
                        std::string h = arr[i].GetString();
                        if (!h.empty()) {
                            ctx->team_handles.push_back(std::move(h));
                        }
                    }
                }
            }
            if (ctx->is_team_mode && !ctx->username.empty()) {
                if (std::find(ctx->team_handles.begin(), ctx->team_handles.end(), ctx->username) ==
                    ctx->team_handles.end()) {
                    ctx->team_handles.push_back(ctx->username);
                }
            }

            // 解析团队各队员独立 Rating（支持 {"alice": 3500, "bob": 1100} 或数组形式）
            if (ctx->is_team_mode && query_doc.HasMember("member_ratings")) {
                const auto& mr = query_doc["member_ratings"];
                auto add_member = [&](const std::string& handle, int r) {
                    int clamped = std::clamp(r, 800, 3500);
                    ctx->team_members.push_back(TeamMember{handle, clamped});
                    if (!handle.empty() &&
                        std::find(ctx->team_handles.begin(), ctx->team_handles.end(), handle) ==
                            ctx->team_handles.end()) {
                        ctx->team_handles.push_back(handle);
                    }
                };
                if (mr.IsObject()) {
                    for (auto it = mr.MemberBegin(); it != mr.MemberEnd(); ++it) {
                        if (it->value.IsNumber()) {
                            add_member(it->name.GetString(),
                                       static_cast<int>(it->value.GetDouble()));
                        }
                    }
                } else if (mr.IsArray()) {
                    for (butil::rapidjson::SizeType i = 0; i < mr.Size(); ++i) {
                        if (mr[i].IsObject() && mr[i].HasMember("rating") &&
                            mr[i]["rating"].IsNumber()) {
                            std::string h;
                            if (mr[i].HasMember("handle") && mr[i]["handle"].IsString()) {
                                h = mr[i]["handle"].GetString();
                            }
                            add_member(h, static_cast<int>(mr[i]["rating"].GetDouble()));
                        } else if (mr[i].IsNumber()) {
                            std::string h = (i < ctx->team_handles.size()) ? ctx->team_handles[i] : "";
                            add_member(h, static_cast<int>(mr[i].GetDouble()));
                        }
                    }
                }
                if (!ctx->team_members.empty()) {
                    std::stable_sort(ctx->team_members.begin(), ctx->team_members.end(),
                                     [](const TeamMember& a, const TeamMember& b) {
                                         return a.rating < b.rating;
                                     });
                    if (!has_explicit_rating) {
                        ctx->rating = ctx->team_members[ctx->team_members.size() / 2].rating;
                    }
                }
            }

            // 解析目标标签过滤
            if (query_doc.HasMember("tags") && query_doc["tags"].IsArray()) {
                const auto& tags_arr = query_doc["tags"];
                for (butil::rapidjson::SizeType i = 0; i < tags_arr.Size(); ++i) {
                    if (tags_arr[i].IsString()) {
                        std::string t = tags_arr[i].GetString();
                        if (!t.empty()) {
                            ctx->preferred_tags.push_back(std::move(t));
                        }
                    }
                }
            }

            // 可选传入近期 AC 种子题（用于冷启动或评测 Item-CF 相似题召回）
            if (query_doc.HasMember("recent_solved") && query_doc["recent_solved"].IsArray()) {
                const auto& arr = query_doc["recent_solved"];
                for (butil::rapidjson::SizeType i = 0; i < arr.Size(); ++i) {
                    if (arr[i].IsString()) {
                        std::string pid = arr[i].GetString();
                        if (!pid.empty()) {
                            ctx->override_recent_solved.push_back(std::move(pid));
                        }
                    }
                }
            }

            // 可选传入分 tag 能力覆盖值（如 {"dp": 1200, "greedy": 1800}）
            if (query_doc.HasMember("tag_ratings") && query_doc["tag_ratings"].IsObject()) {
                for (auto it = query_doc["tag_ratings"].MemberBegin();
                     it != query_doc["tag_ratings"].MemberEnd(); ++it) {
                    if (it->value.IsNumber()) {
                        ctx->override_tag_abilities[it->name.GetString()] = it->value.GetDouble();
                    }
                }
            }

            // 可选传入卡壳 tag 统计（如 {"dp": 4}）
            if (query_doc.HasMember("failed_tags") && query_doc["failed_tags"].IsObject()) {
                for (auto it = query_doc["failed_tags"].MemberBegin();
                     it != query_doc["failed_tags"].MemberEnd(); ++it) {
                    if (it->value.IsInt()) {
                        ctx->override_failed_tags[it->name.GetString()] = it->value.GetInt();
                    }
                }
            }

            // 可选传入各 tag 已 AC / 未 AC 的题目难度列表，直接触发 MAP-IRT 求解
            if (query_doc.HasMember("tag_solved_ratings") &&
                query_doc["tag_solved_ratings"].IsObject()) {
                for (auto it = query_doc["tag_solved_ratings"].MemberBegin();
                     it != query_doc["tag_solved_ratings"].MemberEnd(); ++it) {
                    if (it->value.IsArray()) {
                        auto& vec = ctx->override_tag_solved_ratings[it->name.GetString()];
                        for (butil::rapidjson::SizeType i = 0; i < it->value.Size(); ++i) {
                            if (it->value[i].IsInt()) vec.push_back(it->value[i].GetInt());
                        }
                    }
                }
            }
            if (query_doc.HasMember("tag_failed_ratings") &&
                query_doc["tag_failed_ratings"].IsObject()) {
                for (auto it = query_doc["tag_failed_ratings"].MemberBegin();
                     it != query_doc["tag_failed_ratings"].MemberEnd(); ++it) {
                    if (it->value.IsArray()) {
                        auto& vec = ctx->override_tag_failed_ratings[it->name.GetString()];
                        for (butil::rapidjson::SizeType i = 0; i < it->value.Size(); ++i) {
                            if (it->value[i].IsInt()) vec.push_back(it->value[i].GetInt());
                        }
                    }
                }
            }

            // 前端分流上报的个人/队友画像摘要（命中后直接注入缓存并免去服务端拉取 CF API）
            if (query_doc.HasMember("client_profile") && query_doc["client_profile"].IsObject()) {
                auto cp = ParseClientProfileJson(query_doc["client_profile"], ctx->username);
                if (cp && !cp->handle.empty()) {
                    const std::string low = ToLowerAscii(cp->handle);
                    UserProfileCache::Instance().PutExternalProfile(cp->handle, cp);
                    client_profiles_by_lower[low] = std::move(cp);
                }
            }
            if (query_doc.HasMember("client_profiles") && query_doc["client_profiles"].IsObject()) {
                const auto& cps = query_doc["client_profiles"];
                for (auto it = cps.MemberBegin(); it != cps.MemberEnd(); ++it) {
                    auto cp = ParseClientProfileJson(it->value, it->name.GetString());
                    if (cp && !cp->handle.empty()) {
                        const std::string low = ToLowerAscii(cp->handle);
                        UserProfileCache::Instance().PutExternalProfile(cp->handle, cp);
                        client_profiles_by_lower[low] = std::move(cp);
                    }
                }
            }
        }
    }

    // 1. 拉取个人或团队成员画像（供多路召回种子 + 过滤 + 分 Tag IRT 共用，仅拉一次）
    std::vector<std::string> handles_to_fetch;
    if (ctx->is_team_mode) {
        handles_to_fetch = ctx->team_handles;
    } else if (!ctx->username.empty()) {
        handles_to_fetch.push_back(ctx->username);
    }

    std::unordered_set<std::string> seed_dedup;
    for (const auto& pid : ctx->override_recent_solved) {
        if (seed_dedup.insert(pid).second) {
            ctx->recent_solved_seeds.push_back(pid);
        }
        ctx->excluded_problem_ids.insert(pid);
    }
    // 优先复用前端分流上报的画像摘要，未命中部分走 bthread 并发查询 UserProfileCache
    std::vector<std::shared_ptr<const UserProfile>> fetched_profiles(handles_to_fetch.size());
    std::vector<size_t> missing_indices;
    for (size_t i = 0; i < handles_to_fetch.size(); ++i) {
        auto cit = client_profiles_by_lower.find(ToLowerAscii(handles_to_fetch[i]));
        if (cit != client_profiles_by_lower.end()) {
            fetched_profiles[i] = cit->second;
        } else {
            missing_indices.push_back(i);
        }
    }

    if (missing_indices.size() == 1) {
        size_t idx = missing_indices[0];
        fetched_profiles[idx] = UserProfileCache::Instance().GetUserProfile(handles_to_fetch[idx]);
    } else if (missing_indices.size() > 1) {
        struct FetchArg {
            const std::string* handle;
            std::shared_ptr<const UserProfile>* out;
        };
        auto fetch_fn = [](void* raw) -> void* {
            auto* arg = static_cast<FetchArg*>(raw);
            *(arg->out) = UserProfileCache::Instance().GetUserProfile(*(arg->handle));
            return nullptr;
        };
        std::vector<FetchArg> args(missing_indices.size());
        std::vector<bthread_t> tids(missing_indices.size(), 0);
        for (size_t k = 0; k < missing_indices.size(); ++k) {
            size_t idx = missing_indices[k];
            args[k] = FetchArg{&handles_to_fetch[idx], &fetched_profiles[idx]};
            if (bthread_start_background(&tids[k], nullptr, fetch_fn, &args[k]) != 0) {
                tids[k] = 0;
                fetched_profiles[idx] = UserProfileCache::Instance().GetUserProfile(handles_to_fetch[idx]);
            }
        }
        for (bthread_t tid : tids) {
            if (tid != 0) {
                bthread_join(tid, nullptr);
            }
        }
    }

    for (const auto& profile : fetched_profiles) {
        if (!profile) {
            continue;
        }
        ctx->user_profiles.push_back(profile);
        for (const auto& pid : profile->solved_ids) {
            ctx->excluded_problem_ids.insert(pid);
        }
        for (const auto& exact_t : profile->solved_exact_titles) {
            ctx->excluded_exact_titles.insert(exact_t);
        }
        for (const auto& kv : profile->solved_base_title_max_rating) {
            auto it = ctx->solved_base_title_max_rating.find(kv.first);
            if (it == ctx->solved_base_title_max_rating.end()) {
                ctx->solved_base_title_max_rating[kv.first] = kv.second;
            } else if (kv.second > it->second) {
                it->second = kv.second;
            }
        }
        for (const auto& pid : profile->recent_solved_ids) {
            if (ctx->recent_solved_seeds.size() < 12 && seed_dedup.insert(pid).second) {
                ctx->recent_solved_seeds.push_back(pid);
            }
        }
    }

    // 保留精确 rating 用于 IRT 计算（如 1250 不再向下截断为 1200），仅兜底不低于 800
    ctx->rating = std::max(800, ctx->rating);
    int min_rating = std::max(800, ctx->rating + ctx->min_rating_offset);
    int max_rating = ctx->rating + ctx->max_rating_offset;

    // 如果用户明确指定了 tag 且该 tag 有独立的估算能力，放宽召回窗口覆盖分 tag 能力段
    if (!ctx->preferred_tags.empty()) {
        for (const auto& tag : ctx->preferred_tags) {
            auto ov_it = ctx->override_tag_abilities.find(tag);
            if (ov_it != ctx->override_tag_abilities.end()) {
                int tag_r = static_cast<int>(ov_it->second);
                min_rating = std::min(min_rating, std::max(800, tag_r + ctx->min_rating_offset));
                max_rating = std::max(max_rating, tag_r + ctx->max_rating_offset);
            }
            auto sv_it = ctx->override_tag_solved_ratings.find(tag);
            auto fv_it = ctx->override_tag_failed_ratings.find(tag);
            if (sv_it != ctx->override_tag_solved_ratings.end() ||
                fv_it != ctx->override_tag_failed_ratings.end()) {
                const std::vector<int> empty_vec;
                const auto& sv = sv_it != ctx->override_tag_solved_ratings.end() ? sv_it->second : empty_vec;
                const auto& fv = fv_it != ctx->override_tag_failed_ratings.end() ? fv_it->second : empty_vec;
                int est_r = static_cast<int>(irt::EstimateTagAbilityMAP(sv, fv, ctx->rating));
                min_rating = std::min(min_rating, std::max(800, est_r + ctx->min_rating_offset));
                max_rating = std::max(max_rating, est_r + ctx->max_rating_offset);
            }
            for (const auto& prof : ctx->user_profiles) {
                auto soit = prof->tag_solved_obs.find(tag);
                auto foit = prof->tag_failed_obs.find(tag);
                if (soit != prof->tag_solved_obs.end() || foit != prof->tag_failed_obs.end()) {
                    const std::vector<RatedObs> empty_obs;
                    const auto& so = soit != prof->tag_solved_obs.end() ? soit->second : empty_obs;
                    const auto& fo = foit != prof->tag_failed_obs.end() ? foit->second : empty_obs;
                    int est_r = static_cast<int>(irt::EstimateTagAbilityMAPWeighted(so, fo, ctx->rating));
                    min_rating = std::min(min_rating, std::max(800, est_r + ctx->min_rating_offset));
                    max_rating = std::max(max_rating, est_r + ctx->max_rating_offset);
                }
            }
        }
    }

    std::unordered_set<size_t> candidate_set;

    // === 召回通道 1：连续排序数组二分切片 + 64 位 Tag Bitmask 单指令位运算召回 ===
    const bool has_pref_tags = !ctx->preferred_tags.empty();
    bool all_tags_in_bitmask = true;
    const uint64_t pref_mask =
        has_pref_tags ? ctx->cf_problems->EncodeTagMask(ctx->preferred_tags, &all_tags_in_bitmask)
                      : 0ULL;
    uint64_t exclude_official_mask = 0ULL;
    if (ctx->exclude_special) exclude_official_mask |= TagBitmaskRegistry::kBitSpecial;
    if (ctx->exclude_interactive) exclude_official_mask |= TagBitmaskRegistry::kBitInteractive;

    std::unordered_set<size_t> fallback_tag_matched;
    const bool use_bitmask_filter = !has_pref_tags || (all_tags_in_bitmask && pref_mask != 0ULL);
    if (has_pref_tags && !use_bitmask_filter) {
        for (const auto& tag : ctx->preferred_tags) {
            const auto* indices = ctx->cf_problems->QueryByTag(tag, ctx->include_analyzed_tags);
            if (indices != nullptr) {
                fallback_tag_matched.insert(indices->begin(), indices->end());
            }
        }
    }

    auto collect_rating_range = [&](int low_r, int high_r) -> size_t {
        size_t added = 0;
        std::vector<size_t> range_candidates = ctx->cf_problems->QueryByRatingAndTagMask(
            low_r, high_r, use_bitmask_filter ? pref_mask : 0ULL, ctx->include_analyzed_tags,
            exclude_official_mask);
        for (size_t idx : range_candidates) {
            if (has_pref_tags && !use_bitmask_filter && fallback_tag_matched.count(idx) == 0) {
                continue;
            }
            if (candidate_set.insert(idx).second) {
                ctx->candidate_indices.push_back(idx);
                ++added;
            }
        }
        return added;
    };

    size_t ch1_added = 0;
    if (ctx->is_team_mode && !ctx->team_members.empty()) {
        // 团队分队员模式：为每位队员独立召回匹配其自身 Rating 段的候选，避免高/低分段被平均值拉偏
        for (const auto& member : ctx->team_members) {
            const int m_low = std::max(800, member.rating + ctx->min_rating_offset);
            const int m_high = member.rating + ctx->max_rating_offset;
            size_t added = collect_rating_range(m_low, m_high);
            ch1_added += added;
            if (added < 15) {
                ch1_added += collect_rating_range(std::max(800, m_low - 400), m_high + 300);
            }
        }
    } else {
        ch1_added += collect_rating_range(min_rating, max_rating);
    }
    if (ch1_added > 0) {
        utils::g_channel_bitmask_hits << 1;
    }

    // === 召回通道 2：Item-CF / 内容相似题召回（基于最近 AC 的最多 10 道种子题）===
    size_t ch2_added = 0;
    if (ctx->item_sim && !ctx->recent_solved_seeds.empty()) {
        const size_t max_seeds = std::min<size_t>(10, ctx->recent_solved_seeds.size());
        for (size_t s = 0; s < max_seeds; ++s) {
            const std::string& seed_pid = ctx->recent_solved_seeds[s];
            auto it = ctx->item_sim->find(seed_pid);
            if (it == ctx->item_sim->end()) {
                continue;
            }
            // 越近 AC 的种子题权重越高（轻微衰减）
            const double seed_decay = 1.0 - 0.05 * static_cast<double>(s);
            for (const auto& neighbor : it->second) {
                int idx = ctx->cf_problems->FindIndexById(neighbor.problem_id);
                if (idx < 0) {
                    continue;
                }
                const size_t uidx = static_cast<size_t>(idx);
                const double contrib = neighbor.score * seed_decay;
                double& cur_score = ctx->sim_scores[uidx];
                if (contrib > cur_score) {
                    ctx->sim_seed_id[uidx] = seed_pid;
                }
                cur_score += contrib;
                if (candidate_set.insert(uidx).second) {
                    ctx->candidate_indices.push_back(uidx);
                    ++ch2_added;
                }
            }
        }
    }
    if (ch2_added > 0) {
        utils::g_channel_itemcf_hits << 1;
    }

    // === 兜底召回：若候选数过少，适度放宽难度区间 ===
    if (static_cast<int>(ctx->candidate_indices.size()) < ctx->count * 3) {
        auto fallback = ctx->cf_problems->QueryByRatingAndTagMask(
            std::max(800, min_rating - 300), max_rating + 300,
            use_bitmask_filter ? pref_mask : 0ULL, ctx->include_analyzed_tags,
            exclude_official_mask);
        size_t fb_added = 0;
        for (size_t idx : fallback) {
            if (candidate_set.insert(idx).second) {
                ctx->candidate_indices.push_back(idx);
                ++fb_added;
            }
        }
        if (fb_added > 0) {
            utils::g_channel_fallback_hits << 1;
        }
    }

    return base::Status::OK;
}

}  // namespace suggest
