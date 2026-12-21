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

void BuildTagProfile(const std::vector<std::shared_ptr<const UserProfile>>& profiles,
                     double base_rating,
                     const Context* override_ctx,
                     bool use_dynamic_weights,
                     MemberTagProfile& out) {
    std::unordered_map<std::string, int> agg_solved_cnt;
    std::unordered_map<std::string, int> agg_attempted_cnt;
    std::unordered_map<std::string, int> agg_failed_only_cnt;
    std::unordered_map<std::string, int> agg_recent_cnt;
    std::unordered_map<std::string, int> agg_tle_cnt;
    std::unordered_map<std::string, int> agg_early_wa_cnt;
    std::unordered_map<std::string, int> agg_late_wa_cnt;
    std::unordered_map<std::string, std::vector<RatedObs>> agg_solved_obs;
    std::unordered_map<std::string, std::vector<RatedObs>> agg_failed_obs;
    std::unordered_set<std::string> all_seen_tags;

    for (const auto& profile : profiles) {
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
        for (const auto& kv : profile->tag_tle_counts) {
            agg_tle_cnt[kv.first] += kv.second;
        }
        for (const auto& kv : profile->tag_early_wa_counts) {
            agg_early_wa_cnt[kv.first] += kv.second;
        }
        for (const auto& kv : profile->tag_late_wa_counts) {
            agg_late_wa_cnt[kv.first] += kv.second;
        }
        for (const auto& kv : profile->tag_solved_obs) {
            auto& vec = agg_solved_obs[kv.first];
            vec.insert(vec.end(), kv.second.begin(), kv.second.end());
            all_seen_tags.insert(kv.first);
        }
        for (const auto& kv : profile->tag_failed_obs) {
            auto& vec = agg_failed_obs[kv.first];
            vec.insert(vec.end(), kv.second.begin(), kv.second.end());
            all_seen_tags.insert(kv.first);
        }
    }

    if (override_ctx != nullptr) {
        for (const auto& kv : override_ctx->override_failed_tags) {
            agg_failed_only_cnt[kv.first] += kv.second;
            all_seen_tags.insert(kv.first);
        }
        for (const auto& kv : override_ctx->override_tag_solved_ratings) {
            auto& vec = agg_solved_obs[kv.first];
            for (int r : kv.second) {
                if (r > 0) vec.push_back(RatedObs{r, 1.0});
            }
            agg_solved_cnt[kv.first] += static_cast<int>(kv.second.size());
            all_seen_tags.insert(kv.first);
        }
        for (const auto& kv : override_ctx->override_tag_failed_ratings) {
            auto& vec = agg_failed_obs[kv.first];
            for (int r : kv.second) {
                if (r > 0) vec.push_back(RatedObs{r, 1.0});
            }
            agg_failed_only_cnt[kv.first] += static_cast<int>(kv.second.size());
            all_seen_tags.insert(kv.first);
        }
        for (const auto& kv : override_ctx->override_tag_abilities) {
            all_seen_tags.insert(kv.first);
        }
    }

    // 使用带时间衰减的 CF 官方 Rasch/Elo MAP 估计分 Tag 能力值 theta_{u,t} + 薄弱/卡壳权重 + 前置知识回退
    for (const auto& tag : all_seen_tags) {
        const int solved_cnt = agg_solved_cnt[tag];
        const int attempted_cnt = agg_attempted_cnt[tag];
        const int failed_only_cnt = agg_failed_only_cnt[tag];
        const int recent_cnt = agg_recent_cnt[tag];

        bool applied_override = false;
        if (override_ctx != nullptr) {
            auto ov_it = override_ctx->override_tag_abilities.find(tag);
            if (ov_it != override_ctx->override_tag_abilities.end()) {
                out.tag_abilities[tag] = std::clamp(ov_it->second, 800.0, 3500.0);
                applied_override = true;
            }
        }
        if (!applied_override) {
            auto& solved_obs = agg_solved_obs[tag];
            auto& failed_obs = agg_failed_obs[tag];
            if (!failed_obs.empty() || failed_only_cnt == 0) {
                out.tag_abilities[tag] = irt::EstimateTagAbilityMAPWeighted(
                    solved_obs, failed_obs, base_rating, use_dynamic_weights);
            } else {
                // 仅传入 failed_tags 计数覆盖而无具体难度时，构造等价负观测
                std::vector<RatedObs> synthetic_fails;
                int fail_level = static_cast<int>(std::clamp(base_rating, 800.0, 3500.0));
                for (const auto& obs : solved_obs) {
                    fail_level = std::min(fail_level, obs.rating + 150);
                }
                synthetic_fails.assign(static_cast<size_t>(std::min(failed_only_cnt, 10)),
                                       RatedObs{fail_level, 1.0});
                out.tag_abilities[tag] = irt::EstimateTagAbilityMAPWeighted(
                    solved_obs, synthetic_fails, base_rating, use_dynamic_weights);
            }
        }

        // 基础薄弱分：做得越少权重越高
        double weight = 1.0 / std::sqrt(1.0 + static_cast<double>(solved_cnt));

        // 近期时间衰减：近 30 天内刚大量练过的 tag 适当降权，避免短期审美疲劳
        if (recent_cnt >= 3) {
            weight *= 0.85;
        }

        // 卡壳信号（Struggle Signal）：按去重尝试题数计算通过率，避免“多发 WA 后 AC”误报卡壳
        const double pass_rate =
            attempted_cnt > 0 ? static_cast<double>(solved_cnt) / static_cast<double>(attempted_cnt)
                              : 1.0;
        if (failed_only_cnt >= 2 || (attempted_cnt >= 5 && failed_only_cnt >= 1 && pass_rate < 0.45)) {
            out.struggled_tags.insert(tag);
            weight += std::min(0.65, 0.25 + 0.10 * static_cast<double>(failed_only_cnt));

            // 前置知识图谱回退：卡壳高级 tag 时，给它的前置基础 tag 加分巩固基础
            for (const auto& prereq : irt::GetPrerequisiteTags(tag)) {
                out.prereq_for_tag[prereq] = tag;
            }
        }

        out.tag_weakness_weights[tag] = weight;

        // 统计该专题的主导错因（用于精准解释与精排特征）
        const int t_tle = agg_tle_cnt[tag];
        const int t_early = agg_early_wa_cnt[tag];
        const int t_late = agg_late_wa_cnt[tag];
        const int err_total = t_tle + t_early + t_late;
        if (err_total >= 3) {
            if (t_tle >= t_early && t_tle >= t_late && t_tle >= 2) {
                out.tag_dominant_error[tag] = "tle";
            } else if (t_early >= t_late && t_early >= 2) {
                out.tag_dominant_error[tag] = "early_wa";
            } else if (t_late >= 2) {
                out.tag_dominant_error[tag] = "late_wa";
            }
        }
    }

    // 给前置基础 tag 注入温和加成
    for (const auto& kv : out.prereq_for_tag) {
        const std::string& prereq_tag = kv.first;
        double& w = out.tag_weakness_weights[prereq_tag];
        if (w <= 0.0) {
            w = 1.0;
        }
        w += 0.30;
    }
}

}  // namespace

base::Status FilterProcessor::Exec(Context* ctx) {
    if (ctx == nullptr || !ctx->cf_problems) {
        return base::EARLY_RETURN;
    }

    // 1. 构建全局（个人或统一团队）分 Tag MAP-IRT 能力与薄弱/卡壳画像
    MemberTagProfile global_profile;
    BuildTagProfile(ctx->user_profiles, static_cast<double>(ctx->rating), ctx,
                    ctx->use_dynamic_irt, global_profile);
    ctx->tag_abilities = std::move(global_profile.tag_abilities);
    ctx->tag_weakness_weights = std::move(global_profile.tag_weakness_weights);
    ctx->prereq_for_tag = std::move(global_profile.prereq_for_tag);
    ctx->struggled_tags = std::move(global_profile.struggled_tags);
    ctx->tag_dominant_error = std::move(global_profile.tag_dominant_error);

    // 2. 团队分队员配槽模式：为每位队员独立构建薄弱/卡壳画像，防止分差大时互相污染
    if (ctx->is_team_mode && !ctx->team_members.empty()) {
        std::unordered_map<std::string, int> member_rating_map;
        for (const auto& m : ctx->team_members) {
            if (!m.handle.empty()) {
                member_rating_map[ToLowerAscii(m.handle)] = m.rating;
            }
        }
        for (const auto& prof : ctx->user_profiles) {
            if (!prof || prof->handle.empty()) {
                continue;
            }
            const std::string low_h = ToLowerAscii(prof->handle);
            auto rit = member_rating_map.find(low_h);
            double base_r = (rit != member_rating_map.end())
                                ? static_cast<double>(rit->second)
                                : static_cast<double>(ctx->rating);
            MemberTagProfile mp;
            BuildTagProfile({prof}, base_r, nullptr, ctx->use_dynamic_irt, mp);
            ctx->member_tag_profiles[low_h] = std::move(mp);
        }
    }

    // 3. 过滤已 AC 题、同题镜像/低版本、跨难度区间脏候选（含 Item-CF 召回的 800 分水题）、远古题、无评分题、*special、interactive
    const auto& problems = ctx->cf_problems->GetProblems();
    std::vector<size_t> filtered;
    filtered.reserve(ctx->candidate_indices.size());
    std::unordered_set<std::string> seen_ids;

    // 计算难度硬边界：显式指定 min_offset/max_offset 时严格执行；默认模式允许 ±150 软缓冲但绝不允许 800 分水题穿透高分段
    int hard_min_rating = 800;
    int hard_max_rating = 3500;
    if (ctx->is_team_mode && !ctx->team_members.empty()) {
        int low_m = ctx->team_members.front().rating;
        int high_m = ctx->team_members.back().rating;
        const int slack = ctx->has_custom_offsets ? 0 : 200;
        hard_min_rating = std::max(800, low_m + ctx->min_rating_offset - slack);
        hard_max_rating = std::min(3500, high_m + ctx->max_rating_offset + slack);
    } else {
        const int slack = ctx->has_custom_offsets ? 0 : 150;
        hard_min_rating = std::max(800, ctx->rating + ctx->min_rating_offset - slack);
        hard_max_rating = std::min(3500, ctx->rating + ctx->max_rating_offset + slack);
    }
    if (hard_min_rating > hard_max_rating) {
        std::swap(hard_min_rating, hard_max_rating);
    }

    // 预编码 preferred_tags 64 位位图，加速 O(1) 标签过滤
    bool all_pref_encoded = true;
    const uint64_t pref_mask =
        !ctx->preferred_tags.empty()
            ? ctx->cf_problems->EncodeTagMask(ctx->preferred_tags, &all_pref_encoded)
            : 0ULL;
    const bool use_bitmask_pref = !ctx->preferred_tags.empty() && all_pref_encoded && pref_mask != 0ULL;

    for (size_t idx : ctx->candidate_indices) {
        if (idx >= problems.size()) {
            continue;
        }
        const auto& prob = *problems[idx];
        if (prob.rating() <= 0) {
            continue;
        }
        if (prob.rating() < hard_min_rating || prob.rating() > hard_max_rating) {
            continue;
        }
        if (ctx->min_contest_id > 0 && prob.contest_id() > 0 &&
            prob.contest_id() < ctx->min_contest_id) {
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
        // 同题 Div1/Div2 镜像去重 & Easy/Hard 版本去重（已过更难/同难度版本时不再推简单版，但允许过 Easy 后补 Hard）
        if (!ctx->excluded_exact_titles.empty() || !ctx->solved_base_title_max_rating.empty()) {
            const std::string exact_t = NormalizeExactTitle(prob.title());
            if (!exact_t.empty() && ctx->excluded_exact_titles.count(exact_t) > 0) {
                continue;
            }
            const std::string base_t = NormalizeBaseTitle(prob.title());
            if (!base_t.empty()) {
                auto bit = ctx->solved_base_title_max_rating.find(base_t);
                if (bit != ctx->solved_base_title_max_rating.end() &&
                    (bit->second == 0 || bit->second >= prob.rating())) {
                    continue;
                }
            }
        }
        const uint64_t off_mask = ctx->cf_problems->GetOfficialTagMask(idx);
        if (ctx->exclude_special && (off_mask & TagBitmaskRegistry::kBitSpecial) != 0ULL) {
            continue;
        }
        if (ctx->exclude_interactive && (off_mask & TagBitmaskRegistry::kBitInteractive) != 0ULL) {
            continue;
        }
        if (!ctx->preferred_tags.empty()) {
            if (use_bitmask_pref) {
                const uint64_t cmask =
                    ctx->include_analyzed_tags ? ctx->cf_problems->GetCombinedTagMask(idx) : off_mask;
                if ((cmask & pref_mask) == 0ULL) {
                    continue;
                }
            } else {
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
