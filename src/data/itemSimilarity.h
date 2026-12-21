#pragma once

#include <butil/containers/doubly_buffered_data.h>

#include <atomic>
#include <cstdint>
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
// 采用 bRPC DoublyBufferedData (RCU 双缓冲快照)：读路径零互斥锁争用，后台热更新原子切换
class ItemSimilarityTable {
public:
    static bool Load(const std::string& filepath);

    // 检查磁盘文件 mtime/size 变化并原子切换内存快照（供 TimeWheel 定时调用，零停机热更新）
    static bool ReloadIfChanged();
    static void ReloadIfChangedStatic() { ReloadIfChanged(); }

    // 读路径完全无全局互斥锁争用（线程本地读者槽）
    static std::shared_ptr<const ItemSimMap> GetSnapshot() {
        butil::DoublyBufferedData<std::shared_ptr<const ItemSimMap>>::ScopedPtr ptr;
        if (dbd_.Read(&ptr) == 0 && ptr.get() != nullptr) {
            return *ptr;
        }
        return nullptr;
    }

    static void SetSnapshotForTest(std::shared_ptr<const ItemSimMap> snap);

    static uint64_t SnapshotVersion() {
        return version_.load(std::memory_order_acquire);
    }

    static size_t Size() {
        auto snap = GetSnapshot();
        return snap ? snap->size() : 0;
    }

private:
    static butil::DoublyBufferedData<std::shared_ptr<const ItemSimMap>> dbd_;
    static std::mutex write_mutex_;  // 仅串行化后台写入/热重载，读路径不接触此锁
    static std::atomic<uint64_t> version_;
    static std::string filepath_;
    static std::time_t last_mtime_;
    static long long last_size_;
};

}  // namespace suggest
