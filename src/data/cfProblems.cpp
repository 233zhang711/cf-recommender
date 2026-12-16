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

namespace suggest {

std::mutex CfProblemHandler::mutex_;
std::shared_ptr<CfProblems> CfProblemHandler::list_ptr_ = nullptr;

std::vector<size_t> CfProblems::QueryByRatingRange(int min_rating, int max_rating) const {
    std::vector<size_t> result;
    auto low = rating_index_.lower_bound(min_rating);
    auto high = rating_index_.upper_bound(max_rating);
    for (auto it = low; it != high; ++it) {
        result.insert(result.end(), it->second.begin(), it->second.end());
    }
    return result;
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
    rating_index_.clear();
    official_tag_index_.clear();
    combined_tag_index_.clear();
    contest_index_.clear();

    id_to_index_.reserve(problemList.size());
    for (size_t i = 0; i < problemList.size(); ++i) {
        const auto& problem = problemList[i];
        id_to_index_[problem->id()] = i;
        if (problem->rating() > 0) {
            rating_index_[problem->rating()].push_back(i);
        }
        if (problem->contest_id() > 0) {
            contest_index_[problem->contest_id()].push_back(i);
        }

        std::unordered_set<std::string> seen_tags;
        for (int t = 0; t < problem->tag_size(); ++t) {
            const std::string& tag = problem->tag(t);
            official_tag_index_[tag].push_back(i);
            if (seen_tags.insert(tag).second) {
                combined_tag_index_[tag].push_back(i);
            }
        }
        for (int t = 0; t < problem->analyzed_tag_size(); ++t) {
            const std::string& atag = problem->analyzed_tag(t);
            if (seen_tags.insert(atag).second) {
                combined_tag_index_[atag].push_back(i);
            }
        }
    }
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
}

bool CfProblems::SaveToLocalFile() const {
    butil::rapidjson::Document doc;
    doc.SetObject();
    auto& allocator = doc.GetAllocator();

    butil::rapidjson::Value problems(butil::rapidjson::kArrayType);
    butil::rapidjson::Value problemStatistics(butil::rapidjson::kArrayType);

    for (const auto& problem_ptr : problemList) {
        const auto& problem = *problem_ptr;
        butil::rapidjson::Value prob_obj(butil::rapidjson::kObjectType);

        prob_obj.AddMember("name",
                           butil::rapidjson::Value(problem.title().c_str(), allocator), allocator);

        int contest_id = problem.contest_id();
        std::string index_str = problem.index();
        if (contest_id <= 0 || index_str.empty()) {
            // 兜底从 id 提取前导数字作为 contestId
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
        if (problem.rating() > 0) {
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

void CfProblemHandler::ForceRefresh() {
    LOG(INFO) << "Force refreshing problems from Codeforces (safe atomic refresh)";

    auto fresh_problems = std::make_shared<CfProblems>(false);
    if (!fresh_problems->LoadFromCodeforces()) {
        LOG(WARNING) << "ForceRefresh aborted: failed to fetch from Codeforces; keeping existing cache";
        return;
    }

    // 保留已有内存中的 analyzed_tags（若本地文件有离线脚本新增的标签，也一并合并）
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

    Set(fresh_problems);
    current.reset();
    disk_snapshot.reset();
    analyzed_tags_backup.clear();
#ifdef __GLIBC__
    malloc_trim(0);
#endif
    LOG(INFO) << "ForceRefresh completed, active problem count: "
              << fresh_problems->GetProblems().size();
}

}  // namespace suggest
