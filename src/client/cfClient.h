#pragma once
#include <brpc/channel.h>
#include <brpc/policy/gzip_compress.h>
#include <butil/iobuf.h>
#include <butil/logging.h>
#include <json2pb/rapidjson.h>

#include <atomic>
#include <chrono>
#include <mutex>
#include <string>
#include <thread>

#include "constant/status.h"
#include "util/config.h"

namespace suggest {
class CfClient {
public:
    CfClient() {
        status = FetchProblemset(doc);
    }

    static base::Status Init() {
        std::lock_guard<std::mutex> lock(init_mutex_);
        if (initialized_.load()) {
            return base::Status::OK;
        }
        options.protocol = brpc::PROTOCOL_HTTP;
        options.timeout_ms = Config::Instance().cf_timeout_ms();
        options.connect_timeout_ms = 5000;
        const std::string& host = Config::Instance().cf_api_host();
        if (codeforce_channel.Init(host.c_str(), &options) != 0) {
            LOG(ERROR) << "Fail to initialize codeforce_channel for host: " << host;
            return base::Status::HTTP_ERROR;
        }
        initialized_.store(true);
        return base::Status::OK;
    }

    static base::Status FetchJson(const std::string& path,
                                  butil::rapidjson::Document& out_doc,
                                  int timeout_ms = 0) {
        if (!initialized_.load() && Init() != base::Status::OK) {
            LOG(WARNING) << "CfClient channel not initialized, skipping request: " << path;
            return base::HTTP_ERROR;
        }
        brpc::Controller cntl;
        if (timeout_ms > 0) {
            cntl.set_timeout_ms(timeout_ms);
        }
        cntl.http_request().uri() = Config::Instance().cf_api_host() + path;
        // 启用 gzip 传输压缩（bRPC 会自动解压 Content-Encoding: gzip），将 5MB+ 题库响应压缩 ~15 倍
        cntl.http_request().SetHeader("Accept-Encoding", "gzip");
        cntl.http_request().SetHeader("User-Agent", "cf-recommender/2.0");
        codeforce_channel.CallMethod(NULL, &cntl, NULL, NULL, NULL);
        if (cntl.ErrorCode() != 0) {
            LOG(ERROR) << "CF API error (" << path << "): code=" << cntl.ErrorCode()
                       << " text=" << cntl.ErrorText();
            return base::HTTP_ERROR;
        }

        const butil::IOBuf& raw_buf = cntl.response_attachment();
        const std::string* ce = cntl.http_response().GetHeader("Content-Encoding");
        bool is_gzip = (ce != nullptr && ce->find("gzip") != std::string::npos);
        if (!is_gzip && raw_buf.size() >= 2) {
            char magic[2] = {0, 0};
            raw_buf.copy_to(magic, 2);
            if (static_cast<unsigned char>(magic[0]) == 0x1f &&
                static_cast<unsigned char>(magic[1]) == 0x8b) {
                is_gzip = true;
            }
        }
        std::string body;
        if (is_gzip) {
            butil::IOBuf uncompressed;
            if (!brpc::policy::GzipDecompress(raw_buf, &uncompressed)) {
                LOG(ERROR) << "CF API gzip decompress failed for path: " << path;
                return base::EARLY_RETURN;
            }
            body = uncompressed.to_string();
        } else {
            body = raw_buf.to_string();
        }
        if (out_doc.Parse(body.c_str()).HasParseError() || !out_doc.IsObject()) {
            LOG(ERROR) << "CF API JSON parse error for path: " << path
                       << " http_status=" << cntl.http_response().status_code()
                       << " body_len=" << body.size();
            return base::EARLY_RETURN;
        }
        return base::OK;
    }

    static base::Status FetchProblemset(butil::rapidjson::Document& out_doc) {
        const int timeout_ms = Config::Instance().cf_problemset_timeout_ms();
        base::Status st = FetchJson("/api/problemset.problems", out_doc, timeout_ms);
        if (st == base::HTTP_ERROR) {
            LOG(WARNING) << "Retrying /api/problemset.problems once after 1s backoff...";
            std::this_thread::sleep_for(std::chrono::seconds(1));
            st = FetchJson("/api/problemset.problems", out_doc, timeout_ms);
        }
        return st;
    }

    static base::Status FetchUserSubmissions(const std::string& handle,
                                             butil::rapidjson::Document& out_doc,
                                             int count = 2000) {
        if (handle.empty()) {
            return base::EARLY_RETURN;
        }
        const std::string path =
            "/api/user.status?handle=" + handle + "&from=1&count=" + std::to_string(count);
        return FetchJson(path, out_doc);
    }

    base::Status status = base::UNKNOWN;
    butil::rapidjson::Document doc;

    static brpc::ChannelOptions options;
    static brpc::Channel codeforce_channel;
    static std::atomic<bool> initialized_;
    static std::mutex init_mutex_;
};

}  // namespace suggest
