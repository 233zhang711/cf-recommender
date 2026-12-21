#include "data/rerankModel.h"

#include <butil/logging.h>
#include <json2pb/rapidjson.h>
#include <sys/stat.h>

#include <algorithm>
#include <cmath>
#include <utility>

#include "util/jsonFileUtils.h"

namespace suggest {

butil::DoublyBufferedData<std::shared_ptr<const RerankModelData>> RerankModel::dbd_;
std::mutex RerankModel::write_mutex_;
std::atomic<uint64_t> RerankModel::version_{0};
std::string RerankModel::filepath_;
std::time_t RerankModel::last_mtime_ = 0;
long long RerankModel::last_size_ = 0;

double DecisionTree::Eval(const std::array<double, kNumRerankFeatures>& feat) const {
    if (nodes.empty()) {
        return 0.0;
    }
    int cur = 0;
    for (int depth = 0; depth < 16; ++depth) {
        if (cur < 0 || static_cast<size_t>(cur) >= nodes.size()) {
            return 0.0;
        }
        const auto& n = nodes[static_cast<size_t>(cur)];
        if (n.feature < 0 || static_cast<size_t>(n.feature) >= kNumRerankFeatures) {
            return n.value;
        }
        cur = (feat[static_cast<size_t>(n.feature)] <= n.threshold) ? n.left : n.right;
    }
    return 0.0;
}

double RerankModelData::Predict(const std::array<double, kNumRerankFeatures>& feat) const {
    double linear_logit = bias;
    for (size_t i = 0; i < kNumRerankFeatures; ++i) {
        linear_logit += weights[i] * feat[i];
    }

    double tree_logit = 0.0;
    for (const auto& t : trees) {
        tree_logit += tree_learning_rate * t.Eval(feat);
    }

    const double combined = trees.empty()
                                ? linear_logit
                                : (linear_weight * linear_logit + tree_weight * tree_logit);
    if (combined >= 0.0) {
        const double z = std::exp(-std::min(combined, 30.0));
        return 1.0 / (1.0 + z);
    }
    const double z = std::exp(std::max(combined, -30.0));
    return z / (1.0 + z);
}

void RerankModel::SetSnapshotForTest(std::shared_ptr<const RerankModelData> snap) {
    std::lock_guard<std::mutex> lock(write_mutex_);
    auto fn = [](std::shared_ptr<const RerankModelData>& bg,
                 const std::shared_ptr<const RerankModelData>& next) -> size_t {
        bg = next;
        return 1;
    };
    dbd_.Modify(fn, snap);
    version_.fetch_add(1, std::memory_order_release);
}

bool RerankModel::Load(const std::string& filepath) {
    if (filepath.empty() || !utils::FileUtils::FileExists(filepath)) {
        LOG(INFO) << "RerankModel file not found (optional): " << filepath;
        return false;
    }

    struct stat st {};
    const bool has_stat = (stat(filepath.c_str(), &st) == 0);

    std::string content;
    if (!utils::FileUtils::ReadFileContent(filepath, content) || content.empty()) {
        LOG(WARNING) << "RerankModel failed to read: " << filepath;
        return false;
    }

    butil::rapidjson::Document doc;
    if (doc.Parse(content.c_str()).HasParseError() || !doc.IsObject()) {
        LOG(WARNING) << "RerankModel invalid JSON: " << filepath;
        return false;
    }

    auto model = std::make_shared<RerankModelData>();
    if (doc.HasMember("version") && doc["version"].IsString()) {
        model->model_version = doc["version"].GetString();
    }
    if (doc.HasMember("bias") && doc["bias"].IsNumber()) {
        model->bias = doc["bias"].GetDouble();
    }
    if (doc.HasMember("tree_learning_rate") && doc["tree_learning_rate"].IsNumber()) {
        model->tree_learning_rate = doc["tree_learning_rate"].GetDouble();
    }
    if (doc.HasMember("linear_weight") && doc["linear_weight"].IsNumber()) {
        model->linear_weight = doc["linear_weight"].GetDouble();
    }
    if (doc.HasMember("tree_weight") && doc["tree_weight"].IsNumber()) {
        model->tree_weight = doc["tree_weight"].GetDouble();
    }
    if (doc.HasMember("weights") && doc["weights"].IsArray()) {
        const auto& warr = doc["weights"];
        for (butil::rapidjson::SizeType i = 0;
             i < warr.Size() && i < kNumRerankFeatures; ++i) {
            if (warr[i].IsNumber()) {
                model->weights[static_cast<size_t>(i)] = warr[i].GetDouble();
            }
        }
    }
    if (doc.HasMember("trees") && doc["trees"].IsArray()) {
        const auto& tarr = doc["trees"];
        model->trees.reserve(tarr.Size());
        for (butil::rapidjson::SizeType t = 0; t < tarr.Size(); ++t) {
            if (!tarr[t].IsArray()) continue;
            DecisionTree tree;
            const auto& narr = tarr[t];
            tree.nodes.reserve(narr.Size());
            for (butil::rapidjson::SizeType k = 0; k < narr.Size(); ++k) {
                const auto& node_val = narr[k];
                if (!node_val.IsObject()) continue;
                DecisionNode n;
                if (node_val.HasMember("f") && node_val["f"].IsInt()) {
                    n.feature = node_val["f"].GetInt();
                }
                if (node_val.HasMember("thr") && node_val["thr"].IsNumber()) {
                    n.threshold = node_val["thr"].GetDouble();
                }
                if (node_val.HasMember("l") && node_val["l"].IsInt()) {
                    n.left = node_val["l"].GetInt();
                }
                if (node_val.HasMember("r") && node_val["r"].IsInt()) {
                    n.right = node_val["r"].GetInt();
                }
                if (node_val.HasMember("v") && node_val["v"].IsNumber()) {
                    n.value = node_val["v"].GetDouble();
                }
                tree.nodes.push_back(n);
            }
            if (!tree.nodes.empty()) {
                model->trees.push_back(std::move(tree));
            }
        }
    }

    std::shared_ptr<const RerankModelData> next_snap = std::move(model);
    {
        std::lock_guard<std::mutex> lock(write_mutex_);
        auto fn = [](std::shared_ptr<const RerankModelData>& bg,
                     const std::shared_ptr<const RerankModelData>& next) -> size_t {
            bg = next;
            return 1;
        };
        dbd_.Modify(fn, next_snap);
        version_.fetch_add(1, std::memory_order_release);
        filepath_ = filepath;
        if (has_stat) {
            last_mtime_ = st.st_mtime;
            last_size_ = static_cast<long long>(st.st_size);
        }
    }

    LOG(INFO) << "RerankModel loaded (RCU v" << SnapshotVersion()
              << ", ver=" << next_snap->model_version << ", trees=" << next_snap->trees.size()
              << ") from " << filepath;
    return true;
}

bool RerankModel::ReloadIfChanged() {
    std::string path;
    std::time_t prev_mtime = 0;
    long long prev_size = 0;
    {
        std::lock_guard<std::mutex> lock(write_mutex_);
        path = filepath_;
        prev_mtime = last_mtime_;
        prev_size = last_size_;
    }
    if (path.empty()) {
        return false;
    }
    struct stat st {};
    if (stat(path.c_str(), &st) != 0) {
        return false;
    }
    if (st.st_mtime == prev_mtime && static_cast<long long>(st.st_size) == prev_size) {
        return false;
    }
    LOG(INFO) << "RerankModel detected file change, hot-reloading (RCU): " << path;
    return Load(path);
}

}  // namespace suggest
