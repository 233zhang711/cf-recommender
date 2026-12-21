#pragma once

#include <ctime>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

namespace suggest {

struct SimilarItem {
    std::string problem_id;
    double score = 0.0;
};

using ItemSimMap = std::unordered_map<std::string, std::vector<SimilarItem>>;

// 离线相似题倒排表（支持 Item-CF / 内容相似 / 混合表）
// 启动时加载进内存，在线 O(1) 查询，线程安全支持按文件变更零停机热重载
class ItemSimilarityTable {
public:
    static bool Load(const std::string& filepath);

    // 检查磁盘文件 mtime/size 变化并原子切换内存快照（供 TimeWheel 定时调用，零停机热更新）
    static bool ReloadIfChanged();
    static void ReloadIfChangedStatic() { ReloadIfChanged(); }

    static std::shared_ptr<const ItemSimMap> GetSnapshot() {
        std::lock_guard<std::mutex> lock(mutex_);
        return table_ptr_;
    }

    static size_t Size() {
        auto snap = GetSnapshot();
        return snap ? snap->size() : 0;
    }

private:
    static std::mutex mutex_;
    static std::shared_ptr<const ItemSimMap> table_ptr_;
    static std::string filepath_;
    static std::time_t last_mtime_;
    static long long last_size_;
};

}  // namespace suggest
