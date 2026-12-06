#pragma once

#include <cmath>
#include <ctime>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace suggest {

struct UserProfile {
    std::string handle;
    std::unordered_set<std::string> solved_ids;
    std::vector<std::string> recent_solved_ids;  // 最近 AC 的题目（最多 15 题，用于相似题召回）
    std::unordered_map<std::string, int> solved_tag_counts;
    std::unordered_map<std::string, int> attempted_tag_counts;
    std::unordered_map<std::string, int> failed_only_tag_counts;  // 尝试过但至今未 AC 的题目数（卡壳信号）
    std::unordered_map<std::string, int> recent_tag_counts;       // 近 30 天内 AC 分布
    std::unordered_map<std::string, std::vector<int>> tag_solved_ratings;  // 各 tag 已 AC 题目的 rating 列表
    std::unordered_map<std::string, std::vector<int>> tag_failed_ratings;  // 各 tag 尝试未 AC 题目的 rating 列表
    std::time_t updated_at = 0;
};

namespace irt {

// Codeforces 官方 Elo / 1PL-IRT (Rasch) 精确尺度：P(solve) = 1 / (1 + 10^((b - theta) / 400))
// 等价于 1 / (1 + exp(alpha * (b - theta)))，其中 alpha = ln(10) / 400 ≈ 0.0057564627
constexpr double kCfEloAlpha = 0.005756462732485114;

inline double PredictSolveProb(double theta, double problem_rating) {
    const double x = kCfEloAlpha * (theta - problem_rating);
    if (x >= 0.0) {
        const double z = std::exp(-x);
        return 1.0 / (1.0 + z);
    }
    const double z = std::exp(x);
    return z / (1.0 + z);
}

// 基于 CF 官方 Rasch/Elo 模型的最大后验概率估计（MAP）：
// 利用用户在某 tag 下已 AC (y=1) 与尝试未过 (y=0) 的题目难度序列 + 高斯先验 N(global_rating, 280^2)
// 通过一维严格凹函数牛顿法（最多 15 步，微秒级）求解全局最优分 Tag 能力估计 theta_{u,t}
double EstimateTagAbilityMAP(const std::vector<int>& solved_ratings,
                             const std::vector<int>& failed_ratings,
                             double global_rating);

// 兼容旧签名（仅知道失败次数时，在 global_rating 附近构造等价失败观测调用 MAP）
double EstimateTagAbility(const std::vector<int>& solved_ratings,
                          int failed_only_count,
                          double global_rating);

// 返回某高级算法 tag 的前置基础知识点列表（Prerequisite Graph）
const std::vector<std::string>& GetPrerequisiteTags(const std::string& tag);

}  // namespace irt

// 线程安全的用户做题记录 TTL 缓存，用于个性化去重、分 Tag MAP-IRT 与相似题种子召回
class UserProfileCache {
public:
    static UserProfileCache& Instance() {
        static UserProfileCache instance;
        return instance;
    }

    // 获取用户画像（优先命中 TTL 缓存，未命中则请求 CF user.status API）
    std::shared_ptr<const UserProfile> GetUserProfile(const std::string& handle);

private:
    UserProfileCache() = default;

    std::shared_ptr<UserProfile> FetchFromCodeforces(const std::string& handle);

    std::mutex mutex_;
    std::unordered_map<std::string, std::shared_ptr<UserProfile>> cache_;
};

}  // namespace suggest
