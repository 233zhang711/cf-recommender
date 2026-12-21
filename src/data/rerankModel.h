#pragma once

#include <butil/containers/doubly_buffered_data.h>

#include <array>
#include <atomic>
#include <cstdint>
#include <ctime>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

namespace suggest {

constexpr size_t kNumRerankFeatures = 14;

struct DecisionNode {
    int feature = -1;  // < 0 表示叶子节点
    double threshold = 0.0;
    int left = -1;
    int right = -1;
    double value = 0.0;
};

struct DecisionTree {
    std::vector<DecisionNode> nodes;

    double Eval(const std::array<double, kNumRerankFeatures>& feat) const;
};

// 不可变精排模型快照：支持 Logistic 线性权重 + 轻量 GBDT 决策树集成（零外部 ML 依赖，微秒级推理）
struct RerankModelData {
    std::string model_version = "v1-default";
    double bias = 0.0;
    double tree_learning_rate = 0.1;
    double linear_weight = 0.5;
    double tree_weight = 0.5;
    std::array<double, kNumRerankFeatures> weights{};
    std::vector<DecisionTree> trees;

    // 返回 [0, 1] 预测转化分（点击/7日AC 倾向）
    double Predict(const std::array<double, kNumRerankFeatures>& feat) const;
};

// 轻量在线精排模型管理器：RCU 双缓冲无锁读取 + TimeWheel 定时文件热更新
class RerankModel {
public:
    static bool Load(const std::string& filepath);
    static bool ReloadIfChanged();
    static void ReloadIfChangedStatic() { ReloadIfChanged(); }

    static std::shared_ptr<const RerankModelData> GetSnapshot() {
        butil::DoublyBufferedData<std::shared_ptr<const RerankModelData>>::ScopedPtr ptr;
        if (dbd_.Read(&ptr) == 0 && ptr.get() != nullptr) {
            return *ptr;
        }
        return nullptr;
    }

    static void SetSnapshotForTest(std::shared_ptr<const RerankModelData> snap);

    static uint64_t SnapshotVersion() {
        return version_.load(std::memory_order_acquire);
    }

private:
    static butil::DoublyBufferedData<std::shared_ptr<const RerankModelData>> dbd_;
    static std::mutex write_mutex_;
    static std::atomic<uint64_t> version_;
    static std::string filepath_;
    static std::time_t last_mtime_;
    static long long last_size_;
};

}  // namespace suggest
