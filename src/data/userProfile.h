#pragma once

#include <json2pb/rapidjson.h>

#include <cmath>
#include <condition_variable>
#include <ctime>
#include <list>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace suggest {

struct RatedObs {
    int rating = 0;
    double weight = 1.0;
};

struct ProblemVerdictSummary {
    int attempts = 0;
    int max_passed_tests = 0;
    bool has_tle = false;
    bool has_early_wa = false;
    bool has_late_wa = false;
};

// 将 handle 统一转小写用于缓存与索引键，避免大小写不同穿透缓存
std::string ToLowerAscii(const std::string& s);

// 规范化题目完整标题（去首尾空白 + 压缩空格 + 转小写），用于识别 Div1/Div2 镜像重复题
std::string NormalizeExactTitle(const std::string& title);

// 规范化题目基础标题（在完整标题基础上剥离 Easy/Medium/Hard Version 等版本后缀），用于同题多版本去重
std::string NormalizeBaseTitle(const std::string& title);

struct UserProfile {
    std::string handle;
    std::unordered_set<std::string> solved_ids;
    std::unordered_set<std::string> attempted_ids;        // 曾提交过的题目 ID（用于 Upsolve 优先补赛时卡住的题）
    std::unordered_set<int> participated_contests;        // 正式/虚拟参加过的 contestId 集合（供 Upsolve 赛后补题）
    std::unordered_set<std::string> solved_exact_titles;  // 已 AC 题目的规范化完整标题（Div1/Div2 去重）
    std::unordered_map<std::string, int> solved_base_title_max_rating;  // 同源题已 AC 的最高难度（过滤低版本）
    std::vector<std::string> recent_solved_ids;  // 最近 AC 的题目（最多 15 题，用于相似题召回）
    std::unordered_map<std::string, int> solved_tag_counts;
    std::unordered_map<std::string, int> attempted_tag_counts;    // 按去重尝试题数统计（不再按提交次数误算）
    std::unordered_map<std::string, int> failed_only_tag_counts;  // 尝试过但至今未 AC 的题目数（卡壳信号）
    std::unordered_map<std::string, int> recent_tag_counts;       // 近 30 天内 AC 分布
    std::unordered_map<std::string, std::vector<RatedObs>> tag_solved_obs; // 带时间衰减与做题质量权重的正观测
    std::unordered_map<std::string, std::vector<RatedObs>> tag_failed_obs; // 带时间衰减与卡壳权重的负观测
    int first_ac_count = 0;            // 一次 AC（1A）题数
    int total_solved_for_quality = 0;  // 参与做题质量统计的 AC 题数
    int total_wa_before_ac = 0;        // AC 前累计非 OK 提交次数
    // 细分错因诊断：区分复杂度瓶颈（TLE/MLE）、题意/思路偏差（前期 WA <=3）、边界/细节失误（后期 WA >3）
    int total_tle_count = 0;
    int total_early_wa_count = 0;
    int total_late_wa_count = 0;
    std::unordered_map<std::string, int> tag_tle_counts;
    std::unordered_map<std::string, int> tag_early_wa_counts;
    std::unordered_map<std::string, int> tag_late_wa_counts;
    std::unordered_map<std::string, ProblemVerdictSummary> attempted_problem_verdicts;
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

// 带时间衰减与做题质量权重的 MAP 能力估计：use_weights=false 时退化为经典静态等权 MAP（供 A/B 对照与动量计算）
double EstimateTagAbilityMAPWeighted(const std::vector<RatedObs>& solved_obs,
                                     const std::vector<RatedObs>& failed_obs,
                                     double global_rating,
                                     bool use_weights = true);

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

// 解析前端分流上报的轻量用户画像摘要（Echo / TeamFeed / Similar / Profile / Upsolve 共用）
std::shared_ptr<UserProfile> ParseClientProfileJson(const butil::rapidjson::Value& obj,
                                                    const std::string& fallback_handle);

// 线程安全的用户做题记录有界 LRU + Singleflight 缓存（防 OOM 与并发缓存击穿）
class UserProfileCache {
public:
    static constexpr size_t kDefaultMaxEntries = 500;

    static UserProfileCache& Instance() {
        static UserProfileCache instance;
        return instance;
    }

    // 获取用户画像（优先命中 TTL+LRU 缓存；未命中时同 handle 走 Singleflight 合并请求）
    std::shared_ptr<const UserProfile> GetUserProfile(const std::string& handle);

    // 写入前端分流上报的用户画像摘要，避免服务端重复请求 CF API
    void PutExternalProfile(const std::string& handle, std::shared_ptr<UserProfile> profile);

    // 定期清理已超过 3*TTL 的过期画像并归还空闲堆内存，防止长驻进程 RSS 持续膨胀
    size_t SweepExpired();
    static void SweepExpiredStatic() { Instance().SweepExpired(); }

    size_t CacheSize() {
        std::lock_guard<std::mutex> lock(mutex_);
        return cache_.size();
    }

    // 供单测重置缓存容量与清空状态
    void ClearForTest(size_t max_entries = 0) {
        std::lock_guard<std::mutex> lock(mutex_);
        cache_.clear();
        lru_order_.clear();
        in_flight_.clear();
        test_max_entries_override_ = max_entries;
        max_entries_ = max_entries > 0 ? max_entries : kDefaultMaxEntries;
    }

private:
    UserProfileCache() = default;

    struct CacheEntry {
        std::shared_ptr<UserProfile> profile;
        std::list<std::string>::iterator lru_it;
    };

    struct InFlightCall {
        std::mutex mu;
        std::condition_variable cv;
        bool done = false;
        std::shared_ptr<UserProfile> result;
    };

    void InsertLocked(const std::string& cache_key, std::shared_ptr<UserProfile> profile);
    size_t EvictExpiredLocked(std::time_t now);
    std::shared_ptr<UserProfile> FetchFromCodeforces(const std::string& handle);

    std::mutex mutex_;
    size_t max_entries_ = kDefaultMaxEntries;
    size_t test_max_entries_override_ = 0;
    std::list<std::string> lru_order_;
    std::unordered_map<std::string, CacheEntry> cache_;
    std::unordered_map<std::string, std::shared_ptr<InFlightCall>> in_flight_;
};

}  // namespace suggest
