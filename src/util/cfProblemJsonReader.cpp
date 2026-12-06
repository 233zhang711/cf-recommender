#include "cfProblemJsonReader.h"

#include <butil/logging.h>
#include <json2pb/rapidjson.h>
#include <sys/stat.h>

#include "util/config.h"
#include "util/jsonUtils.h"

namespace suggest {

const std::string CfProblemJsonReader::DEFAULT_CACHE_FILE = "cf_problems_cache.json";

std::vector<std::shared_ptr<Feed>> CfProblemJsonReader::LoadAllProblems() {
    return LoadProblemsFromFile(Config::Instance().cache_file_path());
}

std::vector<std::shared_ptr<Feed>> CfProblemJsonReader::LoadProblemsFromFile(
    const std::string& filepath) {
    std::vector<std::shared_ptr<Feed>> result;

    std::ifstream file(filepath);
    if (!file.is_open()) {
        LOG(WARNING) << "Cannot open file: " << filepath;
        return result;
    }

    std::string content((std::istreambuf_iterator<char>(file)),
                        std::istreambuf_iterator<char>());
    file.close();

    if (content.empty()) {
        LOG(WARNING) << "File is empty: " << filepath;
        return result;
    }

    butil::rapidjson::Document doc;
    if (doc.Parse(content.c_str()).HasParseError() || !doc.IsObject()) {
        LOG(ERROR) << "Failed to parse JSON file: " << filepath;
        return result;
    }

    if (!doc.HasMember("problems") || !doc["problems"].IsArray()) {
        LOG(ERROR) << "Invalid JSON format, missing 'problems' array in: " << filepath;
        return result;
    }

    std::map<std::string, int> problem_solved;
    if (doc.HasMember("problemStatistics") && doc["problemStatistics"].IsArray()) {
        const auto& statistics_array = doc["problemStatistics"];
        for (butil::rapidjson::SizeType i = 0; i < statistics_array.Size(); ++i) {
            const auto& stat = statistics_array[i];

            int contestId = 0;
            int solved = 0;
            std::string index;

            if (utils::get_rapidjon_int(stat, "contestId", contestId) &&
                utils::get_rapidjon_string(stat, "index", index)) {
                utils::get_rapidjon_int(stat, "solvedCount", solved, false);
                problem_solved[std::to_string(contestId) + index] = solved;
            }
        }
    }

    const auto& problems_array = doc["problems"];
    result.reserve(problems_array.Size());
    for (butil::rapidjson::SizeType i = 0; i < problems_array.Size(); ++i) {
        auto feed = std::make_shared<Feed>();
        if (ParseProblemFromJson(problems_array[i], *feed, problem_solved)) {
            result.push_back(std::move(feed));
        }
    }

    LOG(INFO) << "Loaded " << result.size() << " problems from " << filepath;
    return result;
}

bool CfProblemJsonReader::ParseProblemFromJson(
    const butil::rapidjson::Value& json_problem,
    Feed& feed,
    const std::map<std::string, int>& problem_solved) {
    std::string name;
    std::string index;
    int contestId = 0;
    int rating = 0;

    if (!utils::get_rapidjon_string(json_problem, "name", name)) {
        return false;
    }
    if (!utils::get_rapidjon_int(json_problem, "contestId", contestId)) {
        return false;
    }
    if (!utils::get_rapidjon_string(json_problem, "index", index)) {
        return false;
    }

    utils::get_rapidjon_int(json_problem, "rating", rating, false);

    std::vector<std::string> tags;
    utils::get_rapidjon_vector_string(json_problem, "tags", tags);

    std::vector<std::string> analyzed_tags;
    utils::get_rapidjon_vector_string(json_problem, "analyzed_tags", analyzed_tags);

    std::string problem_id = std::to_string(contestId) + index;
    feed.set_id(problem_id);
    feed.set_contest_id(contestId);
    feed.set_index(index);
    feed.set_title(name);
    feed.set_rating(rating);

    auto it = problem_solved.find(problem_id);
    feed.set_solved(it != problem_solved.end() ? it->second : 0);

    for (const auto& tag : tags) {
        feed.add_tag(tag);
    }
    for (const auto& atag : analyzed_tags) {
        feed.add_analyzed_tag(atag);
    }

    feed.set_url("https://codeforces.com/problemset/problem/" + std::to_string(contestId) + "/" +
                 index);
    return true;
}

std::vector<std::shared_ptr<Feed>> CfProblemJsonReader::FilterByRating(
    const std::vector<std::shared_ptr<Feed>>& problems,
    int min_rating,
    int max_rating) {
    std::vector<std::shared_ptr<Feed>> result;
    for (const auto& problem : problems) {
        if (problem->rating() >= min_rating && problem->rating() <= max_rating) {
            result.push_back(problem);
        }
    }
    return result;
}

std::vector<std::shared_ptr<Feed>> CfProblemJsonReader::FilterByTags(
    const std::vector<std::shared_ptr<Feed>>& problems,
    const std::vector<std::string>& target_tags) {
    std::vector<std::shared_ptr<Feed>> result;
    for (const auto& problem : problems) {
        bool has_target_tag = false;
        for (int i = 0; i < problem->tag_size() && !has_target_tag; ++i) {
            for (const std::string& target_tag : target_tags) {
                if (problem->tag(i) == target_tag) {
                    has_target_tag = true;
                    break;
                }
            }
        }
        for (int i = 0; i < problem->analyzed_tag_size() && !has_target_tag; ++i) {
            for (const std::string& target_tag : target_tags) {
                if (problem->analyzed_tag(i) == target_tag) {
                    has_target_tag = true;
                    break;
                }
            }
        }
        if (has_target_tag) {
            result.push_back(problem);
        }
    }
    return result;
}

bool CfProblemJsonReader::IsCacheFileValid() {
    struct stat file_stat {};
    const std::string path = Config::Instance().cache_file_path();
    if (stat(path.c_str(), &file_stat) == 0) {
        return file_stat.st_size > 0;
    }
    return false;
}

long CfProblemJsonReader::GetCacheTimestamp() {
    std::ifstream file(Config::Instance().cache_file_path());
    if (!file.is_open()) {
        return 0;
    }

    std::string content((std::istreambuf_iterator<char>(file)),
                        std::istreambuf_iterator<char>());
    file.close();

    butil::rapidjson::Document doc;
    if (doc.Parse(content.c_str()).HasParseError() || !doc.IsObject()) {
        return 0;
    }

    if (doc.HasMember("timestamp") && doc["timestamp"].IsInt64()) {
        return doc["timestamp"].GetInt64();
    }

    return 0;
}

}  // namespace suggest
