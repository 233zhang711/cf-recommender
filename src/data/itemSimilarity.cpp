#include "data/itemSimilarity.h"

#include <butil/logging.h>
#include <json2pb/rapidjson.h>

#include "util/jsonFileUtils.h"

namespace suggest {

std::mutex ItemSimilarityTable::mutex_;
std::shared_ptr<const ItemSimMap> ItemSimilarityTable::table_ptr_ = nullptr;

bool ItemSimilarityTable::Load(const std::string& filepath) {
    if (!utils::FileUtils::FileExists(filepath)) {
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

    {
        std::lock_guard<std::mutex> lock(mutex_);
        table_ptr_ = new_map;
    }

    LOG(INFO) << "Loaded item similarity table for " << new_map->size() << " problems from "
              << filepath;
    return !new_map->empty();
}

}  // namespace suggest
