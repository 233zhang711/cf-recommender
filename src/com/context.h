#pragma once

#include <memory>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "baseStrategy.h"
#include "data/cfProblems.h"
#include "data/itemSimilarity.h"
#include "data/rerankModel.h"
#include "data/userProfile.h"

namespace suggest {

struct TeamMember {
    std::string handle;
    int rating = 1100;
};

struct MemberTagProfile {
    std::unordered_map<std::string, double> tag_abilities;
    std::unordered_map<std::string, double> tag_weakness_weights;
    std::unordered_map<std::string, std::string> prereq_for_tag;
    std::unordered_set<std::string> struggled_tags;
    std::unordered_map<std::string, std::string> tag_dominant_error;  // "tle" | "early_wa" | "late_wa"
};

class Context {
public:
    Context(const HttpRequest* req, HttpResponse* rep, bool team_mode = false)
        : req_(req),
          resp_(rep),
          is_team_mode(team_mode),
          cf_problems(CfProblemHandler::Get()),
          item_sim(ItemSimilarityTable::GetSnapshot()),
          rerank_model(RerankModel::GetSnapshot()) {}

    const HttpRequest* req_;
    HttpResponse* resp_;

    // 请求参数
    bool is_team_mode = false;
    int rating = 1100;
    int min_rating_offset = -300;
    int max_rating_offset = 300;
    bool has_custom_offsets = false;
    int count = 4;
    std::string difficulty_mode = "moderate";  // "easy" | "moderate" | "hard"
    double target_solve_prob = 0.55;
    bool include_analyzed_tags = true;
    bool exclude_special = true;
    bool exclude_interactive = false;
    int min_contest_id = 0;  // 可选：过滤远古比赛（如 1500 仅看近年题风）
    std::string query;
    std::string username;
    std::vector<std::string> team_handles;
    std::vector<TeamMember> team_members;
    std::vector<std::string> preferred_tags;

    // 可选外部覆盖信号（便于冷启动手动指定或本地评测）
    std::vector<std::string> override_recent_solved;
    std::unordered_map<std::string, double> override_tag_abilities;
    std::unordered_map<std::string, int> override_failed_tags;
    std::unordered_map<std::string, std::vector<int>> override_tag_solved_ratings;
    std::unordered_map<std::string, std::vector<int>> override_tag_failed_ratings;

    // 内存只读 RCU 数据快照
    std::shared_ptr<const CfProblems> cf_problems;
    std::shared_ptr<const ItemSimMap> item_sim;
    std::shared_ptr<const RerankModelData> rerank_model;

    // 用户画像快照
    std::vector<std::shared_ptr<const UserProfile>> user_profiles;
    std::vector<std::string> recent_solved_seeds;

    // 流水线中间态
    std::vector<size_t> candidate_indices;
    std::unordered_map<size_t, double> sim_scores;        // 相似题召回分
    std::unordered_map<size_t, std::string> sim_seed_id;  // 触发该候选的最强种子题 ID
    std::unordered_set<std::string> excluded_problem_ids;
    std::unordered_set<std::string> bookmark_problem_ids;         // 站内待补收藏题（在匹配区间内温和提权提醒）
    std::unordered_map<std::string, int> skipped_tag_counts;      // 站内跳过行为统计（高频跳过题型温和降权）
    std::unordered_set<std::string> excluded_exact_titles;
    std::unordered_map<std::string, int> solved_base_title_max_rating;
    std::unordered_map<std::string, double> tag_abilities;          // 分 tag IRT 估算能力 theta_{u,t}
    std::unordered_map<std::string, double> tag_weakness_weights;   // 薄弱/卡壳加权
    std::unordered_map<std::string, std::string> prereq_for_tag;    // 前置 tag -> 所针对的卡壳高级 tag
    std::unordered_set<std::string> struggled_tags;                 // 明确卡壳（多次未 AC）的 tag
    std::unordered_map<std::string, std::string> tag_dominant_error;  // 分 tag 主导错因（tle / early_wa / late_wa）
    std::unordered_map<std::string, MemberTagProfile> member_tag_profiles;  // 团队分队员独立画像（key 为小写 handle）

    // 在线 A/B 实验分桶与链路追踪
    std::string experiment_id = "rec_v3_gbdt_dyn_irt";
    std::string experiment_bucket = "B";  // "A" = control_static | "B" = treatment_gbdt_dyn_fb
    std::string request_id;
    bool use_dynamic_irt = true;
    bool use_station_feedback = true;
    bool use_rerank_model = true;
    bool deterministic_sort = false;  // 供单测/压测关闭随机抖动

    // 最终输出态
    std::vector<size_t> selected_indices;
    std::unordered_map<size_t, double> selected_solve_probs;
    std::unordered_map<size_t, std::string> selected_reasons;
};

}  // namespace suggest
