#pragma once

#include <butil/containers/doubly_buffered_data.h>

#include <atomic>
#include <cstdint>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

#include "client/cfClient.h"
#include "com/dataType.h"
#include "proto/feed.pb.h"
#include "util/config.h"
#include "util/jsonFileUtils.h"
#include "util/jsonUtils.h"

namespace suggest {

// 紧凑连续排列的评分索引项：供 O(log N) 二分切片 + 单条 CPU 位运算标签过滤使用
struct RatingIndexEntry {
    int rating = 0;
    uint32_t idx = 0;
    uint64_t official_mask = 0;
    uint64_t combined_mask = 0;
};

// 64 位算法标签位图编码器（CF 官方全量 37 个算法标签直接映射至 bit 0..63）
class TagBitmaskRegistry {
public:
    static constexpr uint64_t kBitSpecial = (1ULL << 0);
    static constexpr uint64_t kBitInteractive = (1ULL << 1);

    TagBitmaskRegistry();

    // 查找已有标签对应的 bit（未知标签返回 0）
    uint64_t LookupBit(const std::string& tag) const;

    // 分配或返回标签对应的 bit（超过 64 个时返回 0 走兜底）
    uint64_t GetOrAssignBit(const std::string& tag);

    // 将一组标签编码为 64 位掩码；若存在超出 64 位表的长尾标签，all_encoded 置为 false
    uint64_t EncodeMask(const std::vector<std::string>& tags, bool* all_encoded = nullptr) const;

    size_t Size() const { return tag_to_bit_.size(); }

private:
    std::unordered_map<std::string, uint64_t> tag_to_bit_;
    uint32_t next_bit_ = 0;
};

class CfProblems : public DictData<std::string, Feed> {
public:
    explicit CfProblems(bool load_immediately = true) {
        int bucket_count = 16384;
        int load_factor = 80;
        map_.init(bucket_count, load_factor);

        if (!load_immediately) {
            return;
        }

        if (LoadFromLocalFile()) {
            LoadEstimatedMeta(Config::Instance().estimated_meta_file_path());
            LOG(INFO) << "Successfully loaded " << problemList.size()
                      << " problems from local file (elo_estimated=" << estimated_count_ << ")";
            return;
        }

        LOG(INFO) << "Local cache unavailable, loading problems from Codeforces API";
        if (LoadFromCodeforces()) {
            LoadEstimatedMeta(Config::Instance().estimated_meta_file_path());
            SaveToLocalFile();
        }
    }

    const std::vector<std::shared_ptr<Feed>>& GetProblems() const { return problemList; }

    // 连续排序数组 O(log N) 二分切片 + 64 位位图单指令过滤（无 hash 表分配）
    std::vector<size_t> QueryByRatingAndTagMask(int min_rating,
                                                int max_rating,
                                                uint64_t required_any_mask = 0,
                                                bool include_analyzed = true,
                                                uint64_t exclude_official_mask = 0) const;

    // 兼容旧接口：利用连续排序数组二分切片范围查询
    std::vector<size_t> QueryByRatingRange(int min_rating, int max_rating) const;

    // 查询包含指定标签（官方 tag 或 analyzed_tag）的题目索引
    const std::vector<size_t>* QueryByTag(const std::string& tag, bool include_analyzed = true) const;

    // 64 位标签位图 O(1) 查询
    uint64_t LookupTagBit(const std::string& tag) const { return tag_registry_.LookupBit(tag); }
    uint64_t EncodeTagMask(const std::vector<std::string>& tags, bool* all_encoded = nullptr) const {
        return tag_registry_.EncodeMask(tags, all_encoded);
    }
    uint64_t GetOfficialTagMask(size_t idx) const {
        return idx < official_tag_masks_.size() ? official_tag_masks_[idx] : 0ULL;
    }
    uint64_t GetCombinedTagMask(size_t idx) const {
        return idx < combined_tag_masks_.size() ? combined_tag_masks_[idx] : 0ULL;
    }

    // 通过 problem_id (如 "1900C") O(1) 查找在 problemList 中的下标，未找到返回 -1
    int FindIndexById(const std::string& problem_id) const;

    // 通过 contest_id O(1) 查找该场比赛的所有题目索引（供 Upsolve 赛后补题模式使用）
    const std::vector<size_t>* QueryByContestId(int contest_id) const;

    // 无官方 Rating 区域赛题的 Elo 拟合标识
    bool IsEstimatedRating(size_t idx) const {
        return idx < is_estimated_rating_.size() && is_estimated_rating_[idx] != 0;
    }
    size_t EstimatedCount() const { return estimated_count_; }

    // 合并离线 Elo 拟合难度与推断标签（如 1938F 等无官方分区域赛好题）
    size_t LoadEstimatedMeta(const std::string& filepath);

    // 供单测/压测直接注入内存题集并构建全量位图+二分索引
    void LoadFromFeedsForTest(std::vector<std::shared_ptr<Feed>> feeds);

    // 导出当前所有题目的 analyzed_tags 备份（key: problem_id）
    std::unordered_map<std::string, std::vector<std::string>> ExportAnalyzedTags() const;

    // 将备份的 analyzed_tags 合并进当前题目列表并重建索引
    size_t MergeAnalyzedTags(const std::unordered_map<std::string, std::vector<std::string>>& backup);

    bool LoadFromLocalFile();
    bool LoadFromCodeforces();
    bool SaveToLocalFile() const;

    static std::string GetCacheFilePath() {
        return Config::Instance().cache_file_path();
    }

private:
    std::vector<std::shared_ptr<Feed>> problemList;
    std::unordered_map<std::string, size_t> id_to_index_;
    std::vector<RatingIndexEntry> sorted_by_rating_;
    std::vector<uint64_t> official_tag_masks_;
    std::vector<uint64_t> combined_tag_masks_;
    std::vector<uint8_t> is_estimated_rating_;
    size_t estimated_count_ = 0;
    TagBitmaskRegistry tag_registry_;
    std::unordered_map<std::string, std::vector<size_t>> official_tag_index_;
    std::unordered_map<std::string, std::vector<size_t>> combined_tag_index_;
    std::unordered_map<int, std::vector<size_t>> contest_index_;

    void BuildIndices();
    void ParseProblemsFromJson(const butil::rapidjson::Value& problems,
                               const std::unordered_map<std::string, int>& problem_solved);
};

// 采用 bRPC DoublyBufferedData (RCU 双缓冲快照)：读路径零全局互斥锁争用
class CfProblemHandler {
public:
    static void Load() {
        auto pk_ptr = std::make_shared<CfProblems>(true);
        Set(std::move(pk_ptr));
    }

    // 兼容旧调用名
    static void load() { Load(); }

    // 安全的强制刷新（后台拉取 -> 合并 analyzed_tags + Elo 拟合 -> 原子写盘 -> RCU 无锁切换）
    static void ForceRefresh();
    static void forceRefresh() { ForceRefresh(); }

    // 读路径零互斥锁竞争（每线程本地读者槽）
    static std::shared_ptr<const CfProblems> Get() {
        butil::DoublyBufferedData<std::shared_ptr<const CfProblems>>::ScopedPtr ptr;
        if (dbd_.Read(&ptr) == 0 && ptr.get() != nullptr) {
            return *ptr;
        }
        return nullptr;
    }

    static void Set(std::shared_ptr<const CfProblems> ptr);

    static uint64_t SnapshotVersion() {
        return version_.load(std::memory_order_acquire);
    }

private:
    static butil::DoublyBufferedData<std::shared_ptr<const CfProblems>> dbd_;
    static std::mutex write_mutex_;  // 仅串行化后台写入，读路径完全不碰此锁
    static std::atomic<uint64_t> version_;
};

}  // namespace suggest
