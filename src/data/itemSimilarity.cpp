#include "data/itemSimilarity.h"

#include <butil/logging.h>
#include <json2pb/rapidjson.h>
#include <sys/stat.h>

#include <utility>

#include "util/jsonFileUtils.h"

namespace suggest {

butil::DoublyBufferedData<std::shared_ptr<const ItemSimMap>> ItemSimilarityTable::dbd_;
std::mutex ItemSimilarityTable::write_mutex_;
std::atomic<uint64_t> ItemSimilarityTable::version_{0};
std::string ItemSimilarityTable::filepath_;
std::time_t ItemSimilarityTable::last_mtime_ = 0;
long long ItemSimilarityTable::last_size_ = 0;

void ItemSimilarityTable::SetSnapshotForTest(std::shared_ptr<const ItemSimMap> snap) {
    std::lock_guard<std::mutex> lock(write_mutex_);
    auto fn = [](std::shared_ptr<const ItemSimMap>& bg,
                 const std::shared_ptr<const ItemSimMap>& next) -> size_t {
        bg = next;
        return 1;
    };
    dbd_.Modify(fn, snap);
    version_.fetch_add(1, std::memory_order_release);
}

bool ItemSimilarityTable::Load(const std::string& filepath) {
    if (filepath.empty() || !utils::FileUtils::FileExists(filepath)) {
        LOG(INFO) << "ItemSimilarityTable file not found (optional): " << filepath;
        return false;
    }

    struct stat st {};
    const bool has_stat = (stat(filepath.c_str(), &st) == 0);

    std::string content;
    if (!utils::FileUtils::ReadFileContent(filepath, content) || content.empty()) {
        LOG(WARNING) << "ItemSimilarityTable failed to read or empty: " << filepath;
        return false;
    }

    butil::rapidjson::Document doc;
    if (doc.Parse(content.c_str()).HasParseError() || !doc.IsObject()) {
        LOG(WARNING) << "ItemSimilarityTable invalid JSON: " << filepath;
        return false;
    }

    const butil::rapidjson::Value* items_obj = &doc;
    if (doc.HasMember("similarities") && doc["similarities"].IsObject()) {
        items_obj = &doc["similarities"];
    } else if (doc.HasMember("items") && doc["items"].IsObject()) {
        items_obj = &doc["items"];
    }

    auto new_table = std::make_shared<ItemSimMap>();
    new_table->reserve(items_obj->MemberCount());

    size_t edge_count = 0;
    for (auto it = items_obj->MemberBegin(); it != items_obj->MemberEnd(); ++it) {
        if (!it->value.IsArray()) {
            continue;
        }
        std::vector<SimilarItem> neighbors;
        neighbors.reserve(it->value.Size());
        for (butil::rapidjson::SizeType i = 0; i < it->value.Size(); ++i) {
            const auto& elem = it->value[i];
            if (elem.IsArray() && elem.Size() >= 2 && elem[0].IsString() && elem[1].IsNumber()) {
                neighbors.push_back(SimilarItem{elem[0].GetString(), elem[1].GetDouble()});
            } else if (elem.IsObject() && elem.HasMember("id") && elem["id"].IsString()) {
                double sc = (elem.HasMember("score") && elem["score"].IsNumber())
                                ? elem["score"].GetDouble()
                                : 0.5;
                neighbors.push_back(SimilarItem{elem["id"].GetString(), sc});
            }
        }
        if (!neighbors.empty()) {
            edge_count += neighbors.size();
            (*new_table)[it->name.GetString()] = std::move(neighbors);
        }
    }

    std::shared_ptr<const ItemSimMap> next_snap = std::move(new_table);
    {
        std::lock_guard<std::mutex> lock(write_mutex_);
        auto fn = [](std::shared_ptr<const ItemSimMap>& bg,
                     const std::shared_ptr<const ItemSimMap>& next) -> size_t {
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

    LOG(INFO) << "ItemSimilarityTable loaded (RCU v" << SnapshotVersion() << ") "
              << next_snap->size() << " source problems (" << edge_count << " edges) from "
              << filepath;
    return true;
}

bool ItemSimilarityTable::ReloadIfChanged() {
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
    LOG(INFO) << "ItemSimilarityTable detected file change, hot-reloading (RCU): " << path;
    return Load(path);
}

}  // namespace suggest
