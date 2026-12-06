#include <butil/logging.h>

#include <algorithm>
#include <cmath>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "com/context.h"
#include "constant/status.h"
#include "data/userProfile.h"
#include "strategy/strategy.h"

namespace suggest {
namespace {

bool HasTag(const Feed& prob, const std::string& target, bool include_analyzed) {
    for (int i = 0; i < prob.tag_size(); ++i) {
        if (prob.tag(i) == target) {
            return true;
        }
    }
    if (include_analyzed) {
        for (int i = 0; i < prob.analyzed_tag_size(); ++i) {
            if (prob.analyzed_tag(i) == target) {
                return true;
            }
        }
    }
    return false;
}

}  // namespace

base::Status FilterProcessor::Exec(Context* ctx) {
    if (ctx == nullptr || !ctx->cf_problems) {
        return base::EARLY_RETURN;
    }

    // 1. 聚合用户 / 团队在各 tag 上的 AC 难度、尝试次数与未 AC 卡壳数
    std::unordered_map<std::string, int> agg_solved_cnt;
    std::unordered_map<std::string, int> agg_attempted_cnt;
    std::unordered_map<std::string, int> agg_failed_only_cnt;
    std::unordered_map<std::string, int> agg_recent_cnt;
    std::unordered_map<std::string, std::vector<int>> agg_tag_ratings;
    std::unordered_map<std::string, std::vector<int>> agg_tag_failed_ratings;
    std::unordered_set<std::string> all_seen_tags;

    for (const auto& profile : ctx->user_profiles) {
        if (!profile) {
            continue;
        }
        for (const auto& kv : profile->solved_tag_counts) {
            agg_solved_cnt[kv.first] += kv.second;
            all_seen_tags.insert(kv.first);
        }
        for (const auto& kv : profile->attempted_tag_counts) {
            agg_attempted_cnt[kv.first] += kv.second;
            all_seen_tags.insert(kv.first);
        }
        for (const auto& kv : profile->failed_only_tag_counts) {
            agg_failed_only_cnt[kv.first] += kv.second;
            all_seen_tags.insert(kv.first);
        }
        for (const auto& kv : profile->recent_tag_counts) {
            agg_recent_cnt[kv.first] += kv.second;
        }
        for (const auto& kv : profile->tag_solved_ratings) {
            auto& vec = agg_tag_ratings[kv.first];
            vec.insert(vec.end(), kv.second.begin(), kv.second.end());
            all_seen_tags.insert(kv.first);
        }
        for (const auto& kv : profile->tag_failed_ratings) {
            auto& vec = agg_tag_failed_ratings[kv.first];
            vec.insert(vec.end(), kv.second.begin(), kv.second.end());
            all_seen_tags.insert(kv.first);
        }
    }

    // 合并外部显式覆盖信号（tag_ratings / failed_tags / tag_solved_ratings / tag_failed_ratings）
    for (const auto& kv : ctx->override_failed_tags) {
        agg_failed_only_cnt[kv.first] += kv.second;
        all_seen_tags.insert(kv.first);
    }
    for (const auto& kv : ctx->override_tag_solved_ratings) {
        auto& vec = agg_tag_ratings[kv.first];
        vec.insert(vec.end(), kv.second.begin(), kv.second.end());
        agg_solved_cnt[kv.first] += static_cast<int>(kv.second.size());
        all_seen_tags.insert(kv.first);
    }
    for (const auto& kv : ctx->override_tag_failed_ratings) {
        auto& vec = agg_tag_failed_ratings[kv.first];
        vec.insert(vec.end(), kv.second.begin(), kv.second.end());
        agg_failed_only_cnt[kv.first] += static_cast<int>(kv.second.size());
        all_seen_tags.insert(kv.first);
    }
    for (const auto& kv : ctx->override_tag_abilities) {
        all_seen_tags.insert(kv.first);
    }

    // 2. 使用 CF 官方 Rasch/Elo MAP 估计分 Tag 能力值 theta_{u,t} + 薄弱/卡壳权重 + 前置知识回退
    for (const auto& tag : all_seen_tags) {
        const int solved_cnt = agg_solved_cnt[tag];
        const int attempted_cnt = agg_attempted_cnt[tag];
        const int failed_only_cnt = agg_failed_only_cnt[tag];
        const int recent_cnt = agg_recent_cnt[tag];

        auto ov_it = ctx->override_tag_abilities.find(tag);
        if (ov_it != ctx->override_tag_abilities.end()) {
            ctx->tag_abilities[tag] = std::clamp(ov_it->second, 800.0, 3500.0);
        } else if (!agg_tag_failed_ratings[tag].empty()) {
            ctx->tag_abilities[tag] = irt::EstimateTagAbilityMAP(
                agg_tag_ratings[tag], agg_tag_failed_ratings[tag], ctx->rating);
        } else {
            ctx->tag_abilities[tag] =
                irt::EstimateTagAbility(agg_tag_ratings[tag], failed_only_cnt, ctx->rating);
        }

        // 基础薄弱分：做得越少权重越高
        double weight = 1.0 / std::sqrt(1.0 + static_cast<double>(solved_cnt));

        // 近期时间衰减：近 30 天内刚大量练过的 tag 适当降权，避免短期审美疲劳
        if (recent_cnt >= 3) {
            weight *= 0.85;
        }

        // 卡壳信号（Struggle Signal）：尝试多次但未 AC 或通过率低，显著加权
        const double pass_rate =
            attempted_cnt > 0 ? static_cast<double>(solved_cnt) / static_cast<double>(attempted_cnt)
                              : 1.0;
        if (failed_only_cnt >= 2 || (attempted_cnt >= 5 && pass_rate < 0.35)) {
            ctx->struggled_tags.insert(tag);
            weight += std::min(0.65, 0.25 + 0.10 * static_cast<double>(failed_only_cnt));

            // 前置知识图谱回退：卡壳高级 tag 时，给它的前置基础 tag 加分巩固基础
            for (const auto& prereq : irt::GetPrerequisiteTags(tag)) {
                ctx->prereq_for_tag[prereq] = tag;
            }
        }

        ctx->tag_weakness_weights[tag] = weight;
    }

    // 给前置基础 tag 注入温和加成
    for (const auto& kv : ctx->prereq_for_tag) {
        const std::string& prereq_tag = kv.first;
        double& w = ctx->tag_weakness_weights[prereq_tag];
        if (w <= 0.0) {
            w = 1.0;
        }
        w += 0.30;
    }

    // 3. 过滤已 AC 题、无评分题、*special、interactive，并尊重用户显式 tags 约束
    const auto& problems = ctx->cf_problems->GetProblems();
    std::vector<size_t> filtered;
    filtered.reserve(ctx->candidate_indices.size());
    std::unordered_set<std::string> seen_ids;

    for (size_t idx : ctx->candidate_indices) {
        if (idx >= problems.size()) {
            continue;
        }
        const auto& prob = *problems[idx];
        if (prob.rating() <= 0) {
            continue;
        }
        // 过滤低分段异常标错难度/极冷门脏题（如 1662J 标 800 分但仅 292 AC 的网络流题），高分段 ICPC 区域赛不受影响
        if ((prob.rating() <= 1000 && prob.solved() < 1500) ||
            (prob.rating() <= 1300 && prob.solved() < 800) ||
            (prob.rating() <= 1600 && prob.solved() < 400)) {
            continue;
        }
        if (ctx->excluded_problem_ids.count(prob.id()) > 0) {
            continue;
        }
        if (ctx->exclude_special && HasTag(prob, "*special", false)) {
            continue;
        }
        if (ctx->exclude_interactive && HasTag(prob, "interactive", false)) {
            continue;
        }
        if (!ctx->preferred_tags.empty()) {
            bool match_pref = false;
            for (const auto& ptag : ctx->preferred_tags) {
                if (HasTag(prob, ptag, ctx->include_analyzed_tags)) {
                    match_pref = true;
                    break;
                }
            }
            if (!match_pref) {
                continue;
            }
        }
        if (!seen_ids.insert(prob.id()).second) {
            continue;
        }
        filtered.push_back(idx);
    }

    ctx->candidate_indices = std::move(filtered);
    return base::Status::OK;
}

}  // namespace suggest
