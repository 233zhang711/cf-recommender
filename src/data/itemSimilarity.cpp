#include "data/itemSimilarity.h"

#include <butil/logging.h>
#include <json2pb/rapidjson.h>
#include <sys/stat.h>
#ifdef __GLIBC__
#include <malloc.h>
#endif

#include "util/jsonFileUtils.h"

namespace suggest {

std::mutex ItemSimilarityTable::mutex_;
std::shared_ptr<const ItemSimMap> ItemSimilarityTable::table_ptr_ = nullptr;
std::string ItemSimilarityTable::filepath_;
std::time_t ItemSimilarityTable::last_mtime_ = 0;
long long ItemSimilarityTable::last_size_ = 0;

bool ItemSimilarityTable::Load(const std::string& filepath) {
    {
        std::lock_guard<std::mutex> lock(mutex_);
        filepath_ = filepath;
    }

    struct stat st {};
    if (stat(filepath.c_str(), &st) != 0) {
        LOG(INFO) << "Item similarity file not found (optional): " << filepath;
        return false;
    }

    std::string content;
    if (!utils::FileUtils::ReadFileContent(filepath, content) || content.empty()) {
        LOG(WARNING) << "Failed to read or empty item similarity file: " << filepath;
        return false;
    }

    butil::rapidjson::Document doc;
    if (doc.Parse(content.c_str()).HasParseError() || !doc.IsObject()) {
        LOG(ERROR) << "Failed to parse item similarity JSON: " << filepath;
        return false;
    }

    if (!doc.HasMember("similarities") || !doc["similarities"].IsObject()) {
        LOG(ERROR) << "Missing 'similarities' object in: " << filepath;
        return false;
    }

    auto new_map = std::make_shared<ItemSimMap>();
    const auto& sims = doc["similarities"];
    new_map->reserve(sims.MemberCount());

    for (auto it = sims.MemberBegin(); it != sims.MemberEnd(); ++it) {
        if (!it->value.IsArray()) {
            continue;
        }
        std::vector<SimilarItem> neighbors;
        neighbors.reserve(it->value.Size());
        for (butil::rapidjson::SizeType i = 0; i < it->value.Size(); ++i) {
            const auto& pair = it->value[i];
            if (pair.IsArray() && pair.Size() >= 2 && pair[0].IsString() && pair[1].IsNumber()) {
                neighbors.push_back({pair[0].GetString(), pair[1].GetDouble()});
            }
        }
        if (!neighbors.empty()) {
            (*new_map)[it->name.GetString()] = std::move(neighbors);
        }
    }

    std::shared_ptr<const ItemSimMap> old_map;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        old_map = std::move(table_ptr_);
        table_ptr_ = new_map;
        last_mtime_ = st.st_mtime;
        last_size_ = static_cast<long long>(st.st_size);
    }
    if (old_map) {
        old_map.reset();
#ifdef __GLIBC__
        malloc_trim(0);
#endif
    }

    LOG(INFO) << "Loaded item similarity table for " << new_map->size() << " problems from "
              << filepath;
    return !new_map->empty();
}

bool ItemSimilarityTable::ReloadIfChanged() {
    std::string path;
    std::time_t prev_mtime = 0;
    long long prev_size = 0;
    {
        std::lock_guard<std::mutex> lock(mutex_);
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
    LOG(INFO) << "Detected updated item similarity file (" << path << "), hot-reloading...";
    return Load(path);
}

}  // namespace suggest
