#include "cfProblems.h"

#include <butil/logging.h>
#include <json2pb/rapidjson.h>
#ifdef __GLIBC__
#include <malloc.h>
#endif

#include <algorithm>
#include <cctype>
#include <ctime>
#include <unordered_set>
#include <utility>

namespace suggest {

butil::DoublyBufferedData<std::shared_ptr<const CfProblems>> CfProblemHandler::dbd_;
std::mutex CfProblemHandler::write_mutex_;
std::atomic<uint64_t> CfProblemHandler::version_{0};

TagBitmaskRegistry::TagBitmaskRegistry() {
    // 预注册 Codeforces 全量官方算法标签（bit 0 = *special, bit 1 = interactive 固定便于编译期常量判位）
    static const char* const kCanonicalTags[] = {
        "*special",
        "interactive",
        "implementation",
        "math",
        "greedy",
        "dp",
        "data structures",
        "brute force",
        "constructive algorithms",
        "graphs",
        "sortings",
        "binary search",
        "dfs and similar",
        "trees",
        "strings",
        "number theory",
        "combinatorics",
        "geometry",
        "bitmasks",
        "two pointers",
        "dsu",
        "shortest paths",
        "probabilities",
        "divide and conquer",
        "hashing",
        "games",
        "flows",
        "matrices",
        "string suffix structures",
        "fft",
        "graph matchings",
        "ternary search",
        "expression parsing",
        "meet-in-the-middle",
        "2-sat",
        "chinese remainder theorem",
        "schedules",
    };
    tag_to_bit_.reserve(64);
    for (const char* tag : kCanonicalTags) {
        GetOrAssignBit(tag);
    }
}

uint64_t TagBitmaskRegistry::LookupBit(const std::string& tag) const {
    auto it = tag_to_bit_.find(tag);
    return it != tag_to_bit_.end() ? it->second : 0ULL;
}

uint64_t TagBitmaskRegistry::GetOrAssignBit(const std::string& tag) {
    auto it = tag_to_bit_.find(tag);
    if (it != tag_to_bit_.end()) {
        return it->second;
    }
    if (next_bit_ >= 64) {
        return 0ULL;
    }
    const uint64_t bit = (1ULL << next_bit_);
    ++next_bit_;
    tag_to_bit_[tag] = bit;
    return bit;
}

uint64_t TagBitmaskRegistry::EncodeMask(const std::vector<std::string>& tags,
                                        bool* all_encoded) const {
    uint64_t mask = 0ULL;
    bool ok = true;
    for (const auto& t : tags) {
        const uint64_t bit = LookupBit(t);
        if (bit == 0ULL) {
            ok = false;
        } else {
            mask |= bit;
        }
    }
    if (all_encoded != nullptr) {
        *all_encoded = ok;
    }
    return mask;
}

std::vector<size_t> CfProblems::QueryByRatingAndTagMask(int min_rating,
                                                        int max_rating,
                                                        uint64_t required_any_mask,
                                                        bool include_analyzed,
                                                        uint64_t exclude_official_mask) const {
    std::vector<size_t> result;
    if (sorted_by_rating_.empty() || min_rating > max_rating) {
        return result;
    }

    auto low = std::lower_bound(
        sorted_by_rating_.begin(), sorted_by_rating_.end(), min_rating,
        [](const RatingIndexEntry& e, int val) { return e.rating < val; });
    auto high = std::upper_bound(
        low, sorted_by_rating_.end(), max_rating,
        [](int val, const RatingIndexEntry& e) { return val < e.rating; });

    const size_t span = static_cast<size_t>(std::distance(low, high));
    result.reserve(required_any_mask == 0ULL ? span : std::min<size_t>(span, 256));

    for (auto it = low; it != high; ++it) {
        if (exclude_official_mask != 0ULL && (it->official_mask & exclude_official_mask) != 0ULL) {
            continue;
        }
        if (required_any_mask != 0ULL) {
            const uint64_t candidate_mask =
                include_analyzed ? it->combined_mask : it->official_mask;
            if ((candidate_mask & required_any_mask) == 0ULL) {
                continue;
            }
        }
        result.push_back(static_cast<size_t>(it->idx));
    }
    return result;
}

std::vector<size_t> CfProblems::QueryByRatingRange(int min_rating, int max_rating) const {
    return QueryByRatingAndTagMask(min_rating, max_rating, 0ULL, true, 0ULL);
}

const std::vector<size_t>* CfProblems::QueryByTag(const std::string& tag,
                                                  bool include_analyzed) const {
    const auto& index_map = include_analyzed ? combined_tag_index_ : official_tag_index_;
    auto it = index_map.find(tag);
    if (it == index_map.end()) {
        return nullptr;
    }
    return &it->second;
}

int CfProblems::FindIndexById(const std::string& problem_id) const {
    auto it = id_to_index_.find(problem_id);
    if (it == id_to_index_.end()) {
        return -1;
    }
    return static_cast<int>(it->second);
}

const std::vector<size_t>* CfProblems::QueryByContestId(int contest_id) const {
    auto it = contest_index_.find(contest_id);
    if (it == contest_index_.end()) {
        return nullptr;
    }
    return &it->second;
}

void CfProblems::BuildIndices() {
    id_to_index_.clear();
    sorted_by_rating_.clear();
    official_tag_masks_.assign(problemList.size(), 0ULL);
    combined_tag_masks_.assign(problemList.size(), 0ULL);
    if (is_estimated_rating_.size() != problemList.size()) {
        is_estimated_rating_.assign(problemList.size(), 0);
        estimated_count_ = 0;
    }
    official_tag_index_.clear();
    combined_tag_index_.clear();
    contest_index_.clear();

    id_to_index_.reserve(problemList.size());
    sorted_by_rating_.reserve(problemList.size());

    for (size_t i = 0; i < problemList.size(); ++i) {
        const auto& problem = problemList[i];
        id_to_index_[problem->id()] = i;

        if (problem->contest_id() > 0) {
            contest_index_[problem->contest_id()].push_back(i);
        }

        uint64_t off_mask = 0ULL;
        uint64_t comb_mask = 0ULL;
        std::unordered_set<std::string> seen_tags;
        for (int t = 0; t < problem->tag_size(); ++t) {
            const std::string& tag = problem->tag(t);
            const uint64_t bit = tag_registry_.GetOrAssignBit(tag);
            off_mask |= bit;
            comb_mask |= bit;
            official_tag_index_[tag].push_back(i);
            if (seen_tags.insert(tag).second) {
                combined_tag_index_[tag].push_back(i);
            }
        }
        for (int t = 0; t < problem->analyzed_tag_size(); ++t) {
            const std::string& atag = problem->analyzed_tag(t);
            const uint64_t bit = tag_registry_.GetOrAssignBit(atag);
            comb_mask |= bit;
            if (seen_tags.insert(atag).second) {
                combined_tag_index_[atag].push_back(i);
            }
        }

        official_tag_masks_[i] = off_mask;
        combined_tag_masks_[i] = comb_mask;

        if (problem->rating() > 0) {
            sorted_by_rating_.push_back(
                RatingIndexEntry{problem->rating(), static_cast<uint32_t>(i), off_mask, comb_mask});
        }
    }

    std::sort(sorted_by_rating_.begin(), sorted_by_rating_.end(),
              [](const RatingIndexEntry& a, const RatingIndexEntry& b) {
                  if (a.rating != b.rating) return a.rating < b.rating;
                  return a.idx < b.idx;
              });
}

void CfProblems::LoadFromFeedsForTest(std::vector<std::shared_ptr<Feed>> feeds) {
    problemList = std::move(feeds);
    is_estimated_rating_.assign(problemList.size(), 0);
    estimated_count_ = 0;
    for (const auto& p : problemList) {
        if (p) {
            map_[p->id()] = *p;
        }
    }
    BuildIndices();
}

size_t CfProblems::LoadEstimatedMeta(const std::string& filepath) {
    if (filepath.empty() || !utils::FileUtils::FileExists(filepath)) {
        return 0;
    }

    std::string content;
    if (!utils::FileUtils::ReadFileContent(filepath, content) || content.empty()) {
        return 0;
    }

    butil::rapidjson::Document doc;
    if (doc.Parse(content.c_str()).HasParseError() || !doc.IsObject()) {
        LOG(WARNING) << "Invalid estimated meta JSON: " << filepath;
        return 0;
    }

    const butil::rapidjson::Value* probs_obj = &doc;
    if (doc.HasMember("problems") && doc["problems"].IsObject()) {
        probs_obj = &doc["problems"];
    }

    if (is_estimated_rating_.size() != problemList.size()) {
        is_estimated_rating_.assign(problemList.size(), 0);
    }

    size_t applied_rating = 0;
    size_t applied_tags = 0;
    for (auto it = probs_obj->MemberBegin(); it != probs_obj->MemberEnd(); ++it) {
        if (!it->value.IsObject()) continue;
        const std::string pid = it->name.GetString();
        int idx = FindIndexById(pid);
        if (idx < 0 || static_cast<size_t>(idx) >= problemList.size()) continue;

        auto& prob = *problemList[static_cast<size_t>(idx)];
        const auto& meta = it->value;
        double confidence = 0.7;
        if (meta.HasMember("confidence") && meta["confidence"].IsNumber()) {
            confidence = meta["confidence"].GetDouble();
        }
        if (confidence < 0.45) continue;

        if (prob.rating() <= 0 && meta.HasMember("estimated_rating") &&
            meta["estimated_rating"].IsNumber()) {
            int est_r = static_cast<int>(meta["estimated_rating"].GetDouble());
            if (est_r >= 800 && est_r <= 3500) {
                prob.set_rating(est_r);
                is_estimated_rating_[static_cast<size_t>(idx)] = 1;
                ++applied_rating;
            }
        }

        if (meta.HasMember("inferred_tags") && meta["inferred_tags"].IsArray()) {
            std::unordered_set<std::string> existing;
            for (int t = 0; t < prob.tag_size(); ++t) existing.insert(prob.tag(t));
            for (int t = 0; t < prob.analyzed_tag_size(); ++t) existing.insert(prob.analyzed_tag(t));
            bool added_any = false;
            const auto& arr = meta["inferred_tags"];
            for (butil::rapidjson::SizeType k = 0; k < arr.Size() && k < 5; ++k) {
                if (arr[k].IsString()) {
                    std::string tg = arr[k].GetString();
                    if (!tg.empty() && existing.insert(tg).second) {
                        prob.add_analyzed_tag(tg);
                        added_any = true;
                    }
                }
            }
            if (added_any) {
                ++applied_tags;
            }
        }
    }

    estimated_count_ = 0;
    for (uint8_t f : is_estimated_rating_) {
        if (f != 0) ++estimated_count_;
    }
    if (applied_rating > 0 || applied_tags > 0) {
        BuildIndices();
        LOG(INFO) << "Applied Elo estimated meta from " << filepath
                  << ": ratings=" << applied_rating << ", tags=" << applied_tags;
    }
    return applied_rating;
}

std::unordered_map<std::string, std::vector<std::string>> CfProblems::ExportAnalyzedTags() const {
    std::unordered_map<std::string, std::vector<std::string>> backup;
    for (const auto& problem : problemList) {
        if (problem->analyzed_tag_size() > 0) {
            std::vector<std::string> tags;
            tags.reserve(problem->analyzed_tag_size());
            for (int i = 0; i < problem->analyzed_tag_size(); ++i) {
                tags.push_back(problem->analyzed_tag(i));
            }
            backup[problem->id()] = std::move(tags);
        }
    }
    return backup;
}

size_t CfProblems::MergeAnalyzedTags(
    const std::unordered_map<std::string, std::vector<std::string>>& backup) {
    if (backup.empty()) {
        return 0;
    }
    size_t restored = 0;
    for (auto& problem : problemList) {
        auto it = backup.find(problem->id());
        if (it != backup.end() && problem->analyzed_tag_size() == 0) {
            for (const auto& tag : it->second) {
                problem->add_analyzed_tag(tag);
            }
            map_[problem->id()] = *problem;
            ++restored;
        }
    }
    if (restored > 0) {
        BuildIndices();
    }
    return restored;
}

bool CfProblems::LoadFromLocalFile() {
    const std::string filepath = GetCacheFilePath();
    if (!utils::FileUtils::FileExists(filepath)) {
        LOG(INFO) << "Local problems file not found: " << filepath;
        return false;
    }

    std::string content;
    if (!utils::FileUtils::ReadFileContent(filepath, content) || content.empty()) {
        LOG(WARNING) << "Failed to read or empty local problems file: " << filepath;
        return false;
    }

    butil::rapidjson::Document doc;
    if (doc.Parse(content.c_str()).HasParseError() || !doc.IsObject()) {
        LOG(ERROR) << "Failed to parse local problems file: " << filepath;
        return false;
    }

    if (!doc.HasMember("problems") || !doc["problems"].IsArray()) {
        LOG(ERROR) << "Invalid format in local problems file: missing problems";
        return false;
    }

    std::unordered_map<std::string, int> problem_solved;
    if (doc.HasMember("problemStatistics") && doc["problemStatistics"].IsArray()) {
        const auto& statistics = doc["problemStatistics"];
        problem_solved.reserve(statistics.Size());
        for (butil::rapidjson::SizeType i = 0; i < statistics.Size(); ++i) {
            int contestId = 0;
            std::string index;
            int solved = 0;
            if (utils::get_rapidjon_int(statistics[i], "contestId", contestId) &&
                utils::get_rapidjon_string(statistics[i], "index", index)) {
                utils::get_rapidjon_int(statistics[i], "solvedCount", solved, false);
                problem_solved[std::to_string(contestId) + index] = solved;
            }
        }
    }

    ParseProblemsFromJson(doc["problems"], problem_solved);
    BuildIndices();
    LOG(INFO) << "Loaded " << problemList.size() << " problems from " << filepath;
    return !problemList.empty();
}

bool CfProblems::LoadFromCodeforces() {
    butil::rapidjson::Document doc;
    if (CfClient::FetchProblemset(doc) != base::OK) {
        LOG(WARNING) << "Failed to fetch problemset from Codeforces API";
        return false;
    }

    if (!doc.HasMember("status") || !doc["status"].IsString()) {
        LOG(WARNING) << "Invalid CF response format";
        return false;
    }

    std::string status = doc["status"].GetString();
    if (status != "OK") {
        LOG(ERROR) << "CF API status: " << status;
        return false;
    }

    if (!doc.HasMember("result") || !doc["result"].IsObject()) {
        LOG(WARNING) << "Missing result in CF response";
        return false;
    }

    const auto& result = doc["result"];
    std::unordered_map<std::string, int> problem_solved;
    if (result.HasMember("problemStatistics") && result["problemStatistics"].IsArray()) {
        const auto& stats = result["problemStatistics"];
        problem_solved.reserve(stats.Size());
        for (butil::rapidjson::SizeType i = 0; i < stats.Size(); ++i) {
            int contestId = 0;
            std::string index;
            int solved = 0;
            if (utils::get_rapidjon_int(stats[i], "contestId", contestId) &&
                utils::get_rapidjon_string(stats[i], "index", index)) {
                utils::get_rapidjon_int(stats[i], "solvedCount", solved, false);
                problem_solved[std::to_string(contestId) + index] = solved;
            }
        }
    }

    if (!result.HasMember("problems") || !result["problems"].IsArray()) {
        LOG(WARNING) << "No problems array in CF response";
        return false;
    }

    ParseProblemsFromJson(result["problems"], problem_solved);
    BuildIndices();
    LOG(INFO) << "Fetched " << problemList.size() << " problems from Codeforces API";
    return !problemList.empty();
}

void CfProblems::ParseProblemsFromJson(
    const butil::rapidjson::Value& problems,
    const std::unordered_map<std::string, int>& problem_solved) {
    problemList.clear();
    problemList.reserve(problems.Size());
    is_estimated_rating_.clear();
    estimated_count_ = 0;

    for (butil::rapidjson::SizeType i = 0; i < problems.Size(); ++i) {
        std::string name;
        int contestId = 0;
        std::string index;
        int rating = 0;

        if (!utils::get_rapidjon_string(problems[i], "name", name) ||
            !utils::get_rapidjon_int(problems[i], "contestId", contestId) ||
            !utils::get_rapidjon_string(problems[i], "index", index)) {
            continue;
        }

        utils::get_rapidjon_int(problems[i], "rating", rating, false);

        std::string problem_ID = std::to_string(contestId) + index;
        std::vector<std::string> tags;
        utils::get_rapidjon_vector_string(problems[i], "tags", tags);

        std::vector<std::string> analyzed_tags;
        utils::get_rapidjon_vector_string(problems[i], "analyzed_tags", analyzed_tags);

        auto feed = std::make_shared<Feed>();
        feed->set_id(problem_ID);
        feed->set_contest_id(contestId);
        feed->set_index(index);
        feed->set_title(name);
        feed->set_rating(rating);

        auto it = problem_solved.find(problem_ID);
        feed->set_solved(it != problem_solved.end() ? it->second : 0);

        for (const auto& tag : tags) {
            feed->add_tag(tag);
        }
        for (const auto& analyzed_tag : analyzed_tags) {
            feed->add_analyzed_tag(analyzed_tag);
        }

        feed->set_url("https://codeforces.com/problemset/problem/" + std::to_string(contestId) +
                      "/" + index);

        map_[feed->id()] = *feed;
        problemList.emplace_back(std::move(feed));
    }
    is_estimated_rating_.assign(problemList.size(), 0);
}

bool CfProblems::SaveToLocalFile() const {
    butil::rapidjson::Document doc;
    doc.SetObject();
    auto& allocator = doc.GetAllocator();

    butil::rapidjson::Value problems(butil::rapidjson::kArrayType);
    butil::rapidjson::Value problemStatistics(butil::rapidjson::kArrayType);

    for (size_t idx = 0; idx < problemList.size(); ++idx) {
        const auto& problem = *problemList[idx];
        butil::rapidjson::Value prob_obj(butil::rapidjson::kObjectType);

        prob_obj.AddMember("name",
                           butil::rapidjson::Value(problem.title().c_str(), allocator), allocator);

        int contest_id = problem.contest_id();
        std::string index_str = problem.index();
        if (contest_id <= 0 || index_str.empty()) {
            const std::string& id = problem.id();
            size_t pos = 0;
            while (pos < id.size() && std::isdigit(static_cast<unsigned char>(id[pos]))) {
                ++pos;
            }
            if (pos > 0 && pos < id.size()) {
                contest_id = std::stoi(id.substr(0, pos));
                index_str = id.substr(pos);
            }
        }

        if (contest_id > 0) {
            prob_obj.AddMember("contestId", contest_id, allocator);
        }
        if (!index_str.empty()) {
            prob_obj.AddMember("index",
                               butil::rapidjson::Value(index_str.c_str(), allocator), allocator);
        }
        // 落盘仅写官方 Rating（Elo 拟合分存于独立的 estimated_meta 文件，避免污染官方缓存）
        if (problem.rating() > 0 && !IsEstimatedRating(idx)) {
            prob_obj.AddMember("rating", problem.rating(), allocator);
        }

        butil::rapidjson::Value tags_array(butil::rapidjson::kArrayType);
        for (int i = 0; i < problem.tag_size(); ++i) {
            tags_array.PushBack(butil::rapidjson::Value(problem.tag(i).c_str(), allocator),
                                allocator);
        }
        prob_obj.AddMember("tags", tags_array, allocator);

        if (problem.analyzed_tag_size() > 0) {
            butil::rapidjson::Value analyzed_tags_array(butil::rapidjson::kArrayType);
            for (int i = 0; i < problem.analyzed_tag_size(); ++i) {
                analyzed_tags_array.PushBack(
                    butil::rapidjson::Value(problem.analyzed_tag(i).c_str(), allocator), allocator);
            }
            prob_obj.AddMember("analyzed_tags", analyzed_tags_array, allocator);
        }

        problems.PushBack(prob_obj, allocator);

        butil::rapidjson::Value stat_obj(butil::rapidjson::kObjectType);
        if (contest_id > 0) {
            stat_obj.AddMember("contestId", contest_id, allocator);
        }
        if (!index_str.empty()) {
            stat_obj.AddMember("index",
                               butil::rapidjson::Value(index_str.c_str(), allocator), allocator);
        }
        stat_obj.AddMember("solvedCount", problem.solved(), allocator);
        problemStatistics.PushBack(stat_obj, allocator);
    }

    doc.AddMember("problems", problems, allocator);
    doc.AddMember("problemStatistics", problemStatistics, allocator);
    doc.AddMember("timestamp", static_cast<int64_t>(std::time(nullptr)), allocator);

    butil::rapidjson::StringBuffer buffer;
    butil::rapidjson::Writer<butil::rapidjson::StringBuffer> writer(buffer);
    doc.Accept(writer);

    return utils::FileUtils::WriteFileContentAtomic(GetCacheFilePath(), buffer.GetString());
}

void CfProblemHandler::Set(std::shared_ptr<const CfProblems> ptr) {
    std::lock_guard<std::mutex> lock(write_mutex_);
    auto fn = [](std::shared_ptr<const CfProblems>& bg,
                 const std::shared_ptr<const CfProblems>& next) -> size_t {
        bg = next;
        return 1;
    };
    dbd_.Modify(fn, ptr);
    version_.fetch_add(1, std::memory_order_release);
}

void CfProblemHandler::ForceRefresh() {
    LOG(INFO) << "Force refreshing problems from Codeforces (safe RCU atomic refresh)";

    auto fresh_problems = std::make_shared<CfProblems>(false);
    if (!fresh_problems->LoadFromCodeforces()) {
        LOG(WARNING) << "ForceRefresh aborted: failed to fetch from Codeforces; keeping existing cache";
        return;
    }

    std::unordered_map<std::string, std::vector<std::string>> analyzed_tags_backup;
    auto current = Get();
    if (current) {
        analyzed_tags_backup = current->ExportAnalyzedTags();
    }

    auto disk_snapshot = std::make_shared<CfProblems>(false);
    if (disk_snapshot->LoadFromLocalFile()) {
        auto disk_tags = disk_snapshot->ExportAnalyzedTags();
        for (auto& kv : disk_tags) {
            analyzed_tags_backup[kv.first] = std::move(kv.second);
        }
    }

    size_t restored = fresh_problems->MergeAnalyzedTags(analyzed_tags_backup);
    LOG(INFO) << "Merged analyzed_tags for " << restored << " problems";

    if (!fresh_problems->SaveToLocalFile()) {
        LOG(WARNING) << "Failed to atomically write refreshed cache file";
    }

    // 落盘后再加载离线 Elo 拟合分与推断标签，不污染官方本地缓存
    fresh_problems->LoadEstimatedMeta(Config::Instance().estimated_meta_file_path());

    Set(fresh_problems);
    current.reset();
    disk_snapshot.reset();
    analyzed_tags_backup.clear();
#ifdef __GLIBC__
    malloc_trim(0);
#endif
    LOG(INFO) << "ForceRefresh completed (RCU v" << SnapshotVersion()
              << "), active problem count: " << fresh_problems->GetProblems().size()
              << ", elo_estimated: " << fresh_problems->EstimatedCount();
}

}  // namespace suggest
