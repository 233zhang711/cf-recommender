#pragma once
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
            LOG(INFO) << "Successfully loaded " << problemList.size() << " problems from local file";
            return;
        }

        LOG(INFO) << "Local cache unavailable, loading problems from Codeforces API";
        if (LoadFromCodeforces()) {
            SaveToLocalFile();
        }
    }

    const std::vector<std::shared_ptr<Feed>>& GetProblems() const { return problemList; }

    // 利用内存 rating 索引快速范围查询，避免全量扫描
    std::vector<size_t> QueryByRatingRange(int min_rating, int max_rating) const;

    // 查询包含指定标签（官方 tag 或 analyzed_tag）的题目索引
    const std::vector<size_t>* QueryByTag(const std::string& tag, bool include_analyzed = true) const;

    // 通过 problem_id (如 "1900C") O(1) 查找在 problemList 中的下标，未找到返回 -1
    int FindIndexById(const std::string& problem_id) const;

    // 通过 contest_id O(1) 查找该场比赛的所有题目索引（供 Upsolve 赛后补题模式使用）
    const std::vector<size_t>* QueryByContestId(int contest_id) const;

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
    std::map<int, std::vector<size_t>> rating_index_;
    std::unordered_map<std::string, std::vector<size_t>> official_tag_index_;
    std::unordered_map<std::string, std::vector<size_t>> combined_tag_index_;
    std::unordered_map<int, std::vector<size_t>> contest_index_;

    void BuildIndices();
    void ParseProblemsFromJson(const butil::rapidjson::Value& problems,
                               const std::unordered_map<std::string, int>& problem_solved);
};

class CfProblemHandler {
public:
    static void Load() {
        auto pk_ptr = std::make_shared<CfProblems>(true);
        Set(pk_ptr);
    }

    // 兼容旧调用名
    static void load() { Load(); }

    // 安全的强制刷新：
    // 1. 先从 CF 拉取到新对象，失败则保留现有内存与本地缓存，绝不误删；
    // 2. 合并现有 analyzed_tags；
    // 3. 原子写入本地缓存文件；
    // 4. 线程安全地切换内存指针。
    static void ForceRefresh();
    static void forceRefresh() { ForceRefresh(); }

    static std::shared_ptr<CfProblems> Get() {
        std::lock_guard<std::mutex> lock(mutex_);
        return list_ptr_;
    }

    static void Set(std::shared_ptr<CfProblems> ptr) {
        std::lock_guard<std::mutex> lock(mutex_);
        list_ptr_ = std::move(ptr);
    }

private:
    static std::mutex mutex_;
    static std::shared_ptr<CfProblems> list_ptr_;
};

}  // namespace suggest
