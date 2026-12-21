#include <butil/logging.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <iomanip>
#include <random>
#include <sstream>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "com/context.h"
#include "constant/status.h"
#include "data/userProfile.h"
#include "strategy/strategy.h"
#include "util/metricManager.h"

namespace suggest {
namespace {

struct ProblemEval {
    double total_score = 0.0;
    double solve_prob = 0.5;
    double effective_theta = 1100.0;
    double irt_fit = 0.0;
    double tag_score = 0.0;
    double sim_score = 0.0;
    double quality_score = 0.0;
    std::string primary_tag;
    std::string prereq_target;
    std::string dominant_error;
    bool hit_struggle = false;
    bool is_estimated_rating = false;
    bool used_model_rerank = false;
};

// 估算用户对该题的有效能力 theta（支持传入分队员独立画像，避免团队薄弱/能力信号串扰）
double ComputeEffectiveTheta(const Feed& prob,
                             const Context& ctx,
                             double fallback_rating,
                             const std::unordered_map<std::string, double>& tag_abilities,
                             std::string& primary_tag) {
    double sum = 0.0;
    int matched = 0;
    double lowest_theta = 1e9;

    // 若用户显式筛选了特定 tag，优先使用该 tag 的能力值
    for (const auto& ptag : ctx.preferred_tags) {
        auto it = tag_abilities.find(ptag);
        if (it != tag_abilities.end()) {
            sum += it->second;
            ++matched;
            if (it->second < lowest_theta) {
                lowest_theta = it->second;
                primary_tag = ptag;
            }
        }
    }

    if (matched == 0) {
        for (int i = 0; i < prob.tag_size(); ++i) {
            const std::string& tag = prob.tag(i);
            auto it = tag_abilities.find(tag);
            if (it != tag_abilities.end()) {
                sum += it->second;
                ++matched;
                if (it->second < lowest_theta) {
                    lowest_theta = it->second;
                    primary_tag = tag;
                }
            } else if (primary_tag.empty()) {
                primary_tag = tag;
            }
        }
    }

    if (matched > 0) {
        return sum / static_cast<double>(matched);
    }
    return fallback_rating;
}

double ComputeTagWeaknessScore(const Feed& prob,
                               bool include_analyzed_tags,
                               const std::unordered_map<std::string, double>& tag_weakness_weights,
                               const std::unordered_set<std::string>& struggled_tags,
                               const std::unordered_map<std::string, std::string>& prereq_for_tag,
                               bool& hit_struggle,
                               std::string& prereq_target) {
    hit_struggle = false;
    prereq_target.clear();

    if (tag_weakness_weights.empty()) {
        return 0.6;
    }

    constexpr double kUnseenTagWeight = 1.05;
    double weighted_sum = 0.0;
    double total_weight = 0.0;

    for (int i = 0; i < prob.tag_size(); ++i) {
        const std::string& tag = prob.tag(i);
        if (struggled_tags.count(tag) > 0) {
            hit_struggle = true;
        }
        auto pit = prereq_for_tag.find(tag);
        if (pit != prereq_for_tag.end() && prereq_target.empty()) {
            prereq_target = pit->second;
        }
        auto it = tag_weakness_weights.find(tag);
        double w = (it != tag_weakness_weights.end()) ? it->second : kUnseenTagWeight;
        weighted_sum += w;
        total_weight += 1.0;
    }

    if (include_analyzed_tags) {
        for (int i = 0; i < prob.analyzed_tag_size(); ++i) {
            const std::string& tag = prob.analyzed_tag(i);
            if (struggled_tags.count(tag) > 0) {
                hit_struggle = true;
            }
            auto it = tag_weakness_weights.find(tag);
            double w = (it != tag_weakness_weights.end()) ? it->second : kUnseenTagWeight;
            weighted_sum += 0.6 * w;
            total_weight += 0.6;
        }
    }

    double avg = total_weight > 0.0 ? (weighted_sum / total_weight) : 0.6;
    return std::min(1.5, avg) / 1.5;  // 归一化到 [0, 1]
}

// 题目时效与质量分：偏好近年比赛（contest_id 越大越贴合现代 CF 风格）与健康通过人数
double ComputeRecencyQualityScore(const Feed& prob) {
    const double cid = static_cast<double>(std::max(0, prob.contest_id()));
    // contest_id >= 1800 -> ~1.0; contest_id ~ 1200 -> 0.72; contest_id ~ 500 -> 0.35
    const double recency = std::clamp((cid - 200.0) / 1800.0, 0.15, 1.0);
    const double pop = std::min(1.0, std::log1p(static_cast<double>(std::max(0, prob.solved()))) / 10.5);
    return 0.65 * recency + 0.35 * pop;
}

std::string BuildReasonText(size_t idx,
                            const Feed& prob,
                            const ProblemEval& eval,
                            const Context& ctx,
                            const TeamMember* target_member = nullptr) {
    std::vector<std::string> parts;
    const int pct = static_cast<int>(std::round(eval.solve_prob * 100.0));

    if (ctx.is_team_mode && target_member != nullptr) {
        if (!target_member->handle.empty()) {
            parts.push_back("适配 " + target_member->handle + " (" +
                            std::to_string(target_member->rating) + ") · 预计攻克率 " +
                            std::to_string(pct) + "%");
        } else {
            parts.push_back("适配 " + std::to_string(target_member->rating) +
                            " 分段 · 预计攻克率 " + std::to_string(pct) + "%");
        }
    } else if (ctx.is_team_mode) {
        parts.push_back("团队梯度难度 " + std::to_string(prob.rating()) + "（预计攻克率 " +
                        std::to_string(pct) + "%）");
    } else if (!eval.primary_tag.empty() && ctx.tag_abilities.count(eval.primary_tag) > 0) {
        const int est = static_cast<int>(std::round(eval.effective_theta));
        parts.push_back(eval.primary_tag + " 估算能力 " + std::to_string(est) + "，匹配 " +
                        std::to_string(pct) + "% 攻克率");
    } else {
        std::string mode_label = "上分档";
        if (ctx.difficulty_mode == "easy") mode_label = "热身档";
        else if (ctx.difficulty_mode == "hard") mode_label = "突破档";
        parts.push_back("匹配 " + std::to_string(pct) + "% 攻克率（" + mode_label + "）");
    }

    if (eval.hit_struggle) {
        parts.push_back("卡壳短板专项补强");
    } else if (!eval.prereq_target.empty()) {
        parts.push_back("前置基础巩固（针对 " + eval.prereq_target + "）");
    }

    if (eval.dominant_error == "tle") {
        parts.push_back("针对性优化复杂度/常数（历史 TLE 偏高）");
    } else if (eval.dominant_error == "early_wa") {
        parts.push_back("强化题意建模与思路拆解");
    } else if (eval.dominant_error == "late_wa") {
        parts.push_back("针对性打磨边界细节与对拍");
    }

    if (eval.is_estimated_rating) {
        parts.push_back("区域赛 Elo 拟合难度 ~" + std::to_string(prob.rating()));
    }

    auto sim_it = ctx.sim_seed_id.find(idx);
    if (ctx.use_station_feedback && ctx.bookmark_problem_ids.count(prob.id()) > 0) {
        parts.push_back("待补收藏提醒");
    } else if (sim_it != ctx.sim_seed_id.end() && eval.sim_score > 0.05) {
        parts.push_back("与近期 AC " + sim_it->second + " 相似");
    } else if (prob.contest_id() >= 1600 && prob.solved() >= 3000) {
        parts.push_back("近年高频好题");
    }

    std::ostringstream oss;
    for (size_t i = 0; i < parts.size(); ++i) {
        if (i > 0) oss << " | ";
        oss << parts[i];
    }
    return oss.str();
}

bool IsUntagged(const Feed& prob, bool include_analyzed) {
    if (prob.tag_size() > 0) {
        return false;
    }
    if (include_analyzed && prob.analyzed_tag_size() > 0) {
        return false;
    }
    return true;
}

bool HasConflict(const Feed& prob,
                 const std::unordered_set<std::string>& used_tags,
                 const std::unordered_set<int>& used_contests,
                 const std::unordered_set<std::string>& used_base_titles,
                 int untagged_picked,
                 bool include_analyzed,
                 bool strict_tag_disjoint) {
    if (prob.contest_id() > 0 && used_contests.count(prob.contest_id()) > 0) {
        return true;
    }
    const std::string base_t = NormalizeBaseTitle(prob.title());
    if (!base_t.empty() && used_base_titles.count(base_t) > 0) {
        return true;
    }
    if (!strict_tag_disjoint) {
        return false;
    }
    // 区域赛等无 tag 好题（如 ICPC 镜像赛）不降权，但单次严格多样性下最多占 1 席，防止因空 tag 绕过去重
    if (IsUntagged(prob, include_analyzed)) {
        return untagged_picked >= 1;
    }
    for (int i = 0; i < prob.tag_size(); ++i) {
        if (used_tags.count(prob.tag(i)) > 0) {
            return true;
        }
    }
    if (prob.tag_size() == 0 && include_analyzed) {
        for (int i = 0; i < prob.analyzed_tag_size(); ++i) {
            if (used_tags.count(prob.analyzed_tag(i)) > 0) {
                return true;
            }
        }
    }
    return false;
}

void MarkUsed(const Feed& prob,
              std::unordered_set<std::string>& used_tags,
              std::unordered_set<int>& used_contests,
              std::unordered_set<std::string>& used_base_titles,
              int& untagged_picked,
              bool include_analyzed) {
    if (prob.contest_id() > 0) {
        used_contests.insert(prob.contest_id());
    }
    const std::string base_t = NormalizeBaseTitle(prob.title());
    if (!base_t.empty()) {
        used_base_titles.insert(base_t);
    }
    if (IsUntagged(prob, include_analyzed)) {
        ++untagged_picked;
    }
    for (int i = 0; i < prob.tag_size(); ++i) {
        used_tags.insert(prob.tag(i));
    }
    if (prob.tag_size() == 0 && include_analyzed) {
        for (int i = 0; i < prob.analyzed_tag_size(); ++i) {
            used_tags.insert(prob.analyzed_tag(i));
        }
    }
}

}  // namespace

base::Status SortProcessor::Exec(Context* ctx) {
    if (ctx == nullptr || !ctx->cf_problems) {
        return base::EARLY_RETURN;
    }

    ctx->selected_indices.clear();
    ctx->selected_solve_probs.clear();
    ctx->selected_reasons.clear();

    if (ctx->candidate_indices.empty()) {
        LOG(WARNING) << "SortProcessor: no candidates available";
        return base::Status::OK;
    }

    const auto& problems = ctx->cf_problems->GetProblems();
    thread_local std::mt19937 rng{std::random_device{}()};
    std::uniform_real_distribution<double> jitter_dist(0.0, 0.20);

    std::unordered_set<size_t> selected_set;
    std::unordered_set<std::string> used_tags;
    std::unordered_set<int> used_contests;
    std::unordered_set<std::string> used_base_titles;
    int untagged_picked = 0;

    static const MemberTagProfile kEmptyMemberProfile;

    auto evaluate_problem = [&](size_t idx,
                                double target_prob,
                                double override_target_rating,
                                double override_base_rating = 0.0,
                                const MemberTagProfile* member_profile = nullptr,
                                bool use_member_isolation = false) -> ProblemEval {
        const auto& prob = *problems[idx];
        ProblemEval eval;

        const double fallback_r =
            override_base_rating > 0.0 ? override_base_rating : static_cast<double>(ctx->rating);
        const auto& abilities = use_member_isolation
                                    ? (member_profile ? member_profile->tag_abilities
                                                      : kEmptyMemberProfile.tag_abilities)
                                    : ctx->tag_abilities;
        const auto& weakness = use_member_isolation
                                   ? (member_profile ? member_profile->tag_weakness_weights
                                                     : kEmptyMemberProfile.tag_weakness_weights)
                                   : ctx->tag_weakness_weights;
        const auto& struggled = use_member_isolation
                                    ? (member_profile ? member_profile->struggled_tags
                                                      : kEmptyMemberProfile.struggled_tags)
                                    : ctx->struggled_tags;
        const auto& prereq = use_member_isolation
                                 ? (member_profile ? member_profile->prereq_for_tag
                                                   : kEmptyMemberProfile.prereq_for_tag)
                                 : ctx->prereq_for_tag;

        eval.effective_theta =
            ComputeEffectiveTheta(prob, *ctx, fallback_r, abilities, eval.primary_tag);
        eval.solve_prob =
            irt::PredictSolveProb(eval.effective_theta, static_cast<double>(prob.rating()));

        if (override_target_rating > 0.0) {
            // 团队模式各槽位按目标难度梯度贴合度打分（分队员配槽时收紧方差，避免飘到其他分段）
            const double sigma = use_member_isolation ? 220.0 : 350.0;
            double diff = std::abs(static_cast<double>(prob.rating()) - override_target_rating) / sigma;
            eval.irt_fit = std::exp(-0.5 * diff * diff);
        } else {
            // 个人模式按 IRT 目标攻克概率高斯核打分（Easy~0.75, Moderate~0.55, Hard~0.30）
            double dp = (eval.solve_prob - target_prob) / 0.18;
            eval.irt_fit = std::exp(-0.5 * dp * dp);
        }

        eval.tag_score = ComputeTagWeaknessScore(prob, ctx->include_analyzed_tags, weakness,
                                                 struggled, prereq, eval.hit_struggle,
                                                 eval.prereq_target);

        auto sit = ctx->sim_scores.find(idx);
        eval.sim_score = (sit != ctx->sim_scores.end()) ? std::min(1.0, sit->second) : 0.0;
        eval.quality_score = ComputeRecencyQualityScore(prob);

        // 站内行为反馈闭环：仅在实验组 B（use_station_feedback=true）启用收藏提权与高频跳过题型降权
        double feedback_adj = 0.0;
        const bool is_bookmarked = (ctx->use_station_feedback && !ctx->is_team_mode &&
                                    ctx->bookmark_problem_ids.count(prob.id()) > 0);
        if (is_bookmarked) {
            feedback_adj += 0.09;
        }
        double skip_pen = 0.0;
        if (ctx->use_station_feedback && !ctx->is_team_mode && !ctx->skipped_tag_counts.empty() &&
            prob.tag_size() > 0) {
            int max_skip = 0;
            for (int t = 0; t < prob.tag_size(); ++t) {
                auto skit = ctx->skipped_tag_counts.find(prob.tag(t));
                if (skit != ctx->skipped_tag_counts.end() && skit->second > max_skip) {
                    max_skip = skit->second;
                }
            }
            if (max_skip >= 3) {
                skip_pen = std::min(0.10, 0.025 * static_cast<double>(max_skip - 2));
                feedback_adj -= skip_pen;
            }
        }

        // 错因画像匹配与 Elo 拟合难度标记
        const auto& dom_errors = use_member_isolation
                                     ? (member_profile ? member_profile->tag_dominant_error
                                                       : kEmptyMemberProfile.tag_dominant_error)
                                     : ctx->tag_dominant_error;
        if (!eval.primary_tag.empty()) {
            auto eit = dom_errors.find(eval.primary_tag);
            if (eit != dom_errors.end()) {
                eval.dominant_error = eit->second;
            }
        }
        eval.is_estimated_rating = ctx->cf_problems->IsEstimatedRating(idx);

        const double w_irt = ctx->use_station_feedback ? 0.38 : 0.40;
        const double w_tag = ctx->use_station_feedback ? 0.26 : 0.24;
        const double heuristic_score = w_irt * eval.irt_fit +
                                       w_tag * eval.tag_score +
                                       0.18 * eval.sim_score +
                                       0.14 * eval.quality_score;

        double base_score = heuristic_score;
        // 实验组 B 且加载了离线精排模型时，启用 14 维特征 Logistic + GBDT 融合精排
        if (ctx->use_rerank_model && ctx->rerank_model && !ctx->is_team_mode) {
            const double rating_diff_norm =
                (static_cast<double>(prob.rating()) - eval.effective_theta) / 400.0;
            const double cid = static_cast<double>(std::max(0, prob.contest_id()));
            const double recency_f = std::clamp((cid - 200.0) / 1800.0, 0.15, 1.0);
            const double pop_f =
                std::min(1.0, std::log1p(static_cast<double>(std::max(0, prob.solved()))) / 10.5);
            const std::array<double, kNumRerankFeatures> feat = {
                eval.irt_fit,
                eval.solve_prob,
                rating_diff_norm,
                std::abs(rating_diff_norm),
                eval.tag_score,
                eval.hit_struggle ? 1.0 : 0.0,
                eval.prereq_target.empty() ? 0.0 : 1.0,
                eval.sim_score,
                recency_f,
                pop_f,
                is_bookmarked ? 1.0 : 0.0,
                skip_pen * 10.0,
                eval.is_estimated_rating ? 1.0 : 0.0,
                eval.dominant_error.empty() ? 0.0 : 1.0,
            };
            const double model_prob = ctx->rerank_model->Predict(feat);
            base_score = 0.62 * model_prob + 0.38 * heuristic_score;
            eval.used_model_rerank = true;
            utils::g_rerank_model_calls << 1;
        }

        const double jitter = ctx->deterministic_sort ? 0.0 : jitter_dist(rng);
        eval.total_score = base_score + feedback_adj + jitter;
        return eval;
    };

    if (ctx->is_team_mode) {
        const int target_count = ctx->count;

        if (!ctx->team_members.empty()) {
            // 团队分队员配槽模式：按各队员自身 Rating 分配题目名额，避免分差大时被平均值拉偏
            struct TeamSlotSpec {
                const TeamMember* member;
                double target_rating;
                int band_low;
                int band_high;
            };

            auto compute_member_band = [&](int r, int& out_low, int& out_high) {
                if (ctx->difficulty_mode == "easy") {
                    out_low = r - 350;
                    out_high = r + 50;
                } else if (ctx->difficulty_mode == "hard") {
                    out_low = r;
                    out_high = r + 350;
                } else {
                    out_low = r - 150;
                    out_high = r + 250;
                }
                out_high = std::clamp(out_high, 800, 3500);
                out_low = std::clamp(out_low, 800, out_high);
            };

            std::vector<TeamSlotSpec> slot_specs;
            slot_specs.reserve(static_cast<size_t>(target_count));
            const int num_members = static_cast<int>(ctx->team_members.size());

            if (target_count >= num_members) {
                const int base_slots = target_count / num_members;
                const int rem_slots = target_count % num_members;
                for (int i = 0; i < num_members; ++i) {
                    const int slots_for_m = base_slots + (i < rem_slots ? 1 : 0);
                    const auto& member = ctx->team_members[static_cast<size_t>(i)];
                    int m_low = 800;
                    int m_high = 3500;
                    compute_member_band(member.rating, m_low, m_high);
                    for (int s = 0; s < slots_for_m; ++s) {
                        double ratio = (slots_for_m > 1)
                                           ? static_cast<double>(s) / static_cast<double>(slots_for_m - 1)
                                           : 0.5;
                        double slot_target = m_low + ratio * (m_high - m_low);
                        slot_specs.push_back(TeamSlotSpec{
                            &member,
                            slot_target,
                            std::max(800, m_low - 250),
                            std::min(3500, m_high + 250),
                        });
                    }
                }
            } else {
                for (int slot = 0; slot < target_count; ++slot) {
                    int m_idx = (target_count > 1)
                                    ? static_cast<int>(std::round(
                                          static_cast<double>(slot) * (num_members - 1) /
                                          static_cast<double>(target_count - 1)))
                                    : 0;
                    const auto& member = ctx->team_members[static_cast<size_t>(m_idx)];
                    int m_low = 800;
                    int m_high = 3500;
                    compute_member_band(member.rating, m_low, m_high);
                    double slot_target = 0.5 * (m_low + m_high);
                    slot_specs.push_back(TeamSlotSpec{
                        &member,
                        slot_target,
                        std::max(800, m_low - 250),
                        std::min(3500, m_high + 250),
                    });
                }
            }

            for (const auto& spec : slot_specs) {
                const MemberTagProfile* member_prof = nullptr;
                if (!spec.member->handle.empty()) {
                    auto mpit = ctx->member_tag_profiles.find(ToLowerAscii(spec.member->handle));
                    if (mpit != ctx->member_tag_profiles.end()) {
                        member_prof = &mpit->second;
                    }
                }

                size_t best_idx = problems.size();
                ProblemEval best_eval;
                best_eval.total_score = -1e9;

                const std::pair<bool, bool> passes[3] = {
                    {true, true},    // 严格 tag 去重 + 在该队员难度区间内
                    {false, true},   // 放宽 tag 去重 + 保持在该队员难度区间内
                    {false, false},  // 最终兜底
                };
                for (const auto& pass : passes) {
                    const bool strict_tag = pass.first;
                    const bool require_band = pass.second;
                    for (size_t idx : ctx->candidate_indices) {
                        if (selected_set.count(idx) > 0) {
                            continue;
                        }
                        const auto& prob = *problems[idx];
                        if (require_band &&
                            (prob.rating() < spec.band_low || prob.rating() > spec.band_high)) {
                            continue;
                        }
                        if (HasConflict(prob, used_tags, used_contests, used_base_titles,
                                        untagged_picked, ctx->include_analyzed_tags, strict_tag)) {
                            continue;
                        }
                        ProblemEval ev = evaluate_problem(
                            idx, ctx->target_solve_prob, spec.target_rating,
                            static_cast<double>(spec.member->rating), member_prof, true);
                        if (ev.total_score > best_eval.total_score) {
                            best_eval = std::move(ev);
                            best_idx = idx;
                        }
                    }
                    if (best_idx < problems.size()) {
                        break;
                    }
                }

                if (best_idx < problems.size()) {
                    selected_set.insert(best_idx);
                    ctx->selected_indices.push_back(best_idx);
                    ctx->selected_solve_probs[best_idx] = best_eval.solve_prob;
                    ctx->selected_reasons[best_idx] = BuildReasonText(
                        best_idx, *problems[best_idx], best_eval, *ctx, spec.member);
                    MarkUsed(*problems[best_idx], used_tags, used_contests, used_base_titles,
                             untagged_picked, ctx->include_analyzed_tags);
                }
            }

            std::sort(ctx->selected_indices.begin(), ctx->selected_indices.end(),
                      [&](size_t a, size_t b) { return problems[a]->rating() < problems[b]->rating(); });
            return base::Status::OK;
        }

        // 团队统一分段模式：按单个目标 Rating 线性梯度挑选全队未做过的高质量题单
        const int low_r = std::max(800, ctx->rating + ctx->min_rating_offset);
        const int high_r = std::max(low_r, ctx->rating + ctx->max_rating_offset);

        for (int slot = 0; slot < target_count; ++slot) {
            double ratio = (target_count > 1)
                               ? static_cast<double>(slot) / static_cast<double>(target_count - 1)
                               : 0.5;
            double slot_target_rating = low_r + ratio * (high_r - low_r);

            size_t best_idx = problems.size();
            ProblemEval best_eval;
            best_eval.total_score = -1e9;

            for (bool strict : {true, false}) {
                for (size_t idx : ctx->candidate_indices) {
                    if (selected_set.count(idx) > 0) {
                        continue;
                    }
                    const auto& prob = *problems[idx];
                    if (HasConflict(prob, used_tags, used_contests, used_base_titles,
                                    untagged_picked, ctx->include_analyzed_tags, strict)) {
                        continue;
                    }
                    ProblemEval ev = evaluate_problem(idx, ctx->target_solve_prob, slot_target_rating);
                    if (ev.total_score > best_eval.total_score) {
                        best_eval = std::move(ev);
                        best_idx = idx;
                    }
                }
                if (best_idx < problems.size()) {
                    break;
                }
            }

            if (best_idx < problems.size()) {
                selected_set.insert(best_idx);
                ctx->selected_indices.push_back(best_idx);
                ctx->selected_solve_probs[best_idx] = best_eval.solve_prob;
                ctx->selected_reasons[best_idx] =
                    BuildReasonText(best_idx, *problems[best_idx], best_eval, *ctx);
                MarkUsed(*problems[best_idx], used_tags, used_contests, used_base_titles,
                         untagged_picked, ctx->include_analyzed_tags);
            }
        }

        std::sort(ctx->selected_indices.begin(), ctx->selected_indices.end(),
                  [&](size_t a, size_t b) { return problems[a]->rating() < problems[b]->rating(); });
        return base::Status::OK;
    }

    // 个人模式：评估所有候选，优先从热门经典（前 50%）与中坚题库（50%~85%）均衡抽题，不再强制塞入尾部 15% 极冷门题
    std::unordered_map<size_t, ProblemEval> eval_map;
    eval_map.reserve(ctx->candidate_indices.size());
    for (size_t idx : ctx->candidate_indices) {
        eval_map.emplace(idx, evaluate_problem(idx, ctx->target_solve_prob, 0.0));
    }

    std::vector<size_t> by_popularity = ctx->candidate_indices;
    std::sort(by_popularity.begin(), by_popularity.end(), [&](size_t a, size_t b) {
        return problems[a]->solved() > problems[b]->solved();
    });

    const size_t total = by_popularity.size();
    const size_t top_end = (total + 1) / 2;
    const size_t mid_end = std::min(total, static_cast<size_t>(std::ceil(total * 0.85)));

    std::vector<size_t> popular_bucket(by_popularity.begin(), by_popularity.begin() + top_end);
    std::vector<size_t> solid_bucket(by_popularity.begin() + top_end, by_popularity.begin() + mid_end);

    auto select_idx = [&](size_t idx) {
        selected_set.insert(idx);
        ctx->selected_indices.push_back(idx);
        const auto& ev = eval_map[idx];
        ctx->selected_solve_probs[idx] = ev.solve_prob;
        ctx->selected_reasons[idx] = BuildReasonText(idx, *problems[idx], ev, *ctx);
        MarkUsed(*problems[idx], used_tags, used_contests, used_base_titles, untagged_picked,
                 ctx->include_analyzed_tags);
    };

    auto pick_from_bucket = [&](std::vector<size_t>& bucket, int quota) {
        if (bucket.empty() || quota <= 0) {
            return;
        }
        std::sort(bucket.begin(), bucket.end(), [&](size_t a, size_t b) {
            return eval_map[a].total_score > eval_map[b].total_score;
        });

        int picked = 0;
        for (size_t idx : bucket) {
            if (picked >= quota) {
                break;
            }
            if (selected_set.count(idx) > 0) {
                continue;
            }
            if (!HasConflict(*problems[idx], used_tags, used_contests, used_base_titles,
                             untagged_picked, ctx->include_analyzed_tags, true)) {
                select_idx(idx);
                ++picked;
            }
        }
    };

    const int target = ctx->count;
    const int popular_quota = (target + 1) / 2;
    const int solid_quota = target - popular_quota;

    pick_from_bucket(popular_bucket, popular_quota);
    pick_from_bucket(solid_bucket, solid_quota);

    // 兜底补足：若严格 tag 去重导致数量不足，按综合分补齐（优先避免同场次）
    if (static_cast<int>(ctx->selected_indices.size()) < target) {
        std::vector<size_t> remaining;
        remaining.reserve(ctx->candidate_indices.size());
        for (size_t idx : ctx->candidate_indices) {
            if (selected_set.count(idx) == 0) {
                remaining.push_back(idx);
            }
        }
        std::sort(remaining.begin(), remaining.end(), [&](size_t a, size_t b) {
            return eval_map[a].total_score > eval_map[b].total_score;
        });

        for (bool avoid_same_contest : {true, false}) {
            for (size_t idx : remaining) {
                if (static_cast<int>(ctx->selected_indices.size()) >= target) {
                    break;
                }
                if (selected_set.count(idx) > 0) {
                    continue;
                }
                if (avoid_same_contest) {
                    if (problems[idx]->contest_id() > 0 &&
                        used_contests.count(problems[idx]->contest_id()) > 0) {
                        continue;
                    }
                    const std::string base_t = NormalizeBaseTitle(problems[idx]->title());
                    if (!base_t.empty() && used_base_titles.count(base_t) > 0) {
                        continue;
                    }
                }
                select_idx(idx);
            }
        }
    }

    return base::Status::OK;
}

}  // namespace suggest
