#include <butil/logging.h>
#include <json2pb/rapidjson.h>

#include <algorithm>
#include <unordered_set>
#include <vector>

#include "com/context.h"
#include "constant/status.h"
#include "data/userProfile.h"
#include "strategy/strategy.h"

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

    if (!ctx->query.empty()) {
        butil::rapidjson::Document query_doc;
        if (query_doc.Parse(ctx->query.c_str()).HasParseError() || !query_doc.IsObject()) {
            LOG(WARNING) << "Failed to parse query JSON, using default parameters";
        } else {
            if (query_doc.HasMember("rating") && query_doc["rating"].IsInt()) {
                int r = query_doc["rating"].GetInt();
                if (r > 0) {
                    ctx->rating = r;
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
    for (const auto& handle : handles_to_fetch) {
        auto profile = UserProfileCache::Instance().GetUserProfile(handle);
        if (!profile) {
            continue;
        }
        ctx->user_profiles.push_back(profile);
        for (const auto& pid : profile->solved_ids) {
            ctx->excluded_problem_ids.insert(pid);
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
                auto rit = prof->tag_solved_ratings.find(tag);
                auto fit = prof->tag_failed_ratings.find(tag);
                if (rit != prof->tag_solved_ratings.end() || fit != prof->tag_failed_ratings.end()) {
                    const std::vector<int> empty_vec;
                    const auto& sv = rit != prof->tag_solved_ratings.end() ? rit->second : empty_vec;
                    const auto& fv = fit != prof->tag_failed_ratings.end() ? fit->second : empty_vec;
                    int est_r = static_cast<int>(irt::EstimateTagAbilityMAP(sv, fv, ctx->rating));
                    min_rating = std::min(min_rating, std::max(800, est_r + ctx->min_rating_offset));
                    max_rating = std::max(max_rating, est_r + ctx->max_rating_offset);
                }
            }
        }
    }

    std::unordered_set<size_t> candidate_set;

    // === 召回通道 1：内存 Rating + Tag 倒排索引召回 ===
    std::vector<size_t> rating_candidates =
        ctx->cf_problems->QueryByRatingRange(min_rating, max_rating);

    if (!ctx->preferred_tags.empty()) {
        std::unordered_set<size_t> tag_matched;
        for (const auto& tag : ctx->preferred_tags) {
            const auto* indices = ctx->cf_problems->QueryByTag(tag, ctx->include_analyzed_tags);
            if (indices != nullptr) {
                tag_matched.insert(indices->begin(), indices->end());
            }
        }
        for (size_t idx : rating_candidates) {
            if (tag_matched.count(idx) > 0 && candidate_set.insert(idx).second) {
                ctx->candidate_indices.push_back(idx);
            }
        }
    } else {
        for (size_t idx : rating_candidates) {
            if (candidate_set.insert(idx).second) {
                ctx->candidate_indices.push_back(idx);
            }
        }
    }

    // === 召回通道 2：Item-CF / 内容相似题召回（基于最近 AC 的最多 10 道种子题）===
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
                }
            }
        }
    }

    // === 兜底召回：若候选数过少，适度放宽难度区间 ===
    if (static_cast<int>(ctx->candidate_indices.size()) < ctx->count * 3) {
        auto fallback =
            ctx->cf_problems->QueryByRatingRange(std::max(800, min_rating - 300), max_rating + 300);
        for (size_t idx : fallback) {
            if (candidate_set.insert(idx).second) {
                ctx->candidate_indices.push_back(idx);
            }
        }
    }

    return base::Status::OK;
}

}  // namespace suggest
