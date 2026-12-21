#pragma once

#include <butil/logging.h>
#include <json2pb/rapidjson.h>

#include <cstdlib>
#include <fstream>
#include <sstream>
#include <string>

namespace suggest {

class Config {
public:
    static Config& Instance() {
        static Config instance;
        return instance;
    }

    bool Load(const std::string& config_path) {
        std::ifstream file(config_path);
        if (!file.is_open()) {
            LOG(WARNING) << "Config file not found: " << config_path << ", using defaults";
            return false;
        }

        std::stringstream buffer;
        buffer << file.rdbuf();
        std::string content = buffer.str();

        butil::rapidjson::Document doc;
        if (doc.Parse(content.c_str()).HasParseError() || !doc.IsObject()) {
            LOG(ERROR) << "Failed to parse config file: " << config_path << ", using defaults";
            return false;
        }

        if (doc.HasMember("cache_file_path") && doc["cache_file_path"].IsString()) {
            std::string path = doc["cache_file_path"].GetString();
            if (!path.empty()) {
                cache_file_path_ = path;
            }
        }
        if (doc.HasMember("item_sim_file_path") && doc["item_sim_file_path"].IsString()) {
            std::string path = doc["item_sim_file_path"].GetString();
            if (!path.empty()) {
                item_sim_file_path_ = path;
            }
        }
        if (doc.HasMember("estimated_meta_file_path") && doc["estimated_meta_file_path"].IsString()) {
            std::string path = doc["estimated_meta_file_path"].GetString();
            if (!path.empty()) {
                estimated_meta_file_path_ = path;
            }
        }
        if (doc.HasMember("rerank_model_file_path") && doc["rerank_model_file_path"].IsString()) {
            std::string path = doc["rerank_model_file_path"].GetString();
            if (!path.empty()) {
                rerank_model_file_path_ = path;
            }
        }
        if (doc.HasMember("refresh_interval_ms") && doc["refresh_interval_ms"].IsInt()) {
            int interval = doc["refresh_interval_ms"].GetInt();
            if (interval >= 60000) {
                refresh_interval_ms_ = interval;
            }
        }
        if (doc.HasMember("cf_api_host") && doc["cf_api_host"].IsString()) {
            std::string host = doc["cf_api_host"].GetString();
            if (!host.empty()) {
                cf_api_host_ = host;
            }
        }
        if (doc.HasMember("cf_timeout_ms") && doc["cf_timeout_ms"].IsInt()) {
            int timeout = doc["cf_timeout_ms"].GetInt();
            if (timeout > 0) {
                cf_timeout_ms_ = timeout;
            }
        }
        if (doc.HasMember("cf_problemset_timeout_ms") && doc["cf_problemset_timeout_ms"].IsInt()) {
            int ptimeout = doc["cf_problemset_timeout_ms"].GetInt();
            if (ptimeout >= 5000) {
                cf_problemset_timeout_ms_ = ptimeout;
            }
        }
        if (doc.HasMember("user_cache_ttl_sec") && doc["user_cache_ttl_sec"].IsInt()) {
            int ttl = doc["user_cache_ttl_sec"].GetInt();
            if (ttl >= 0) {
                user_cache_ttl_sec_ = ttl;
            }
        }
        if (doc.HasMember("user_cache_max_entries") && doc["user_cache_max_entries"].IsInt()) {
            int cap = doc["user_cache_max_entries"].GetInt();
            if (cap >= 50 && cap <= 5000) {
                user_cache_max_entries_ = static_cast<size_t>(cap);
            }
        }
        if (doc.HasMember("redis_ip_port") && doc["redis_ip_port"].IsString()) {
            redis_ip_port_ = doc["redis_ip_port"].GetString();
        }

        LOG(INFO) << "Loaded config from " << config_path
                  << ": cache_file_path=" << cache_file_path_
                  << ", refresh_interval_ms=" << refresh_interval_ms_
                  << ", cf_api_host=" << cf_api_host_
                  << ", user_cache_ttl_sec=" << user_cache_ttl_sec_;
        return true;
    }

    const std::string& cache_file_path() const { return cache_file_path_; }
    const std::string& item_sim_file_path() const { return item_sim_file_path_; }
    const std::string& estimated_meta_file_path() const { return estimated_meta_file_path_; }
    const std::string& rerank_model_file_path() const { return rerank_model_file_path_; }
    int refresh_interval_ms() const { return refresh_interval_ms_; }
    const std::string& cf_api_host() const { return cf_api_host_; }
    int cf_timeout_ms() const { return cf_timeout_ms_; }
    int cf_problemset_timeout_ms() const { return cf_problemset_timeout_ms_; }
    int user_cache_ttl_sec() const { return user_cache_ttl_sec_; }
    size_t user_cache_max_entries() const { return user_cache_max_entries_; }
    const std::string& redis_ip_port() const { return redis_ip_port_; }

    void set_cache_file_path(const std::string& path) { cache_file_path_ = path; }
    void set_estimated_meta_file_path(const std::string& path) { estimated_meta_file_path_ = path; }
    void set_rerank_model_file_path(const std::string& path) { rerank_model_file_path_ = path; }

private:
    Config() {
        const char* env_cache = std::getenv("CF_LIKE_CACHE_FILE");
        if (env_cache != nullptr && env_cache[0] != '\0') {
            cache_file_path_ = env_cache;
        }
    }

    std::string cache_file_path_ = "cf_problems_cache.json";
    std::string item_sim_file_path_ = "cf_item_sim.json";
    std::string estimated_meta_file_path_ = "cf_estimated_meta.json";
    std::string rerank_model_file_path_ = "cf_rerank_model.json";
    int refresh_interval_ms_ = 7200000;  // 2 hours
    std::string cf_api_host_ = "https://codeforces.com";
    int cf_timeout_ms_ = 10000;
    int cf_problemset_timeout_ms_ = 25000;
    int user_cache_ttl_sec_ = 300;       // 5 minutes
    size_t user_cache_max_entries_ = 500;
    std::string redis_ip_port_;
};

}  // namespace suggest
