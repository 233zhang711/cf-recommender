#include <brpc/channel.h>
#include <brpc/redis.h>
#include <brpc/restful.h>
#include <brpc/server.h>
#include <butil/logging.h>
#include <gflags/gflags.h>
#include <json2pb/pb_to_json.h>

#include "com/baseStrategy.h"
#include "com/context.h"
#include "data/cfProblems.h"
#include "data/itemSimilarity.h"
#include "handler/server.h"
#include "proto/http.pb.h"
#include "util/config.h"
#include "util/jsonUtils.h"
#include "util/timeWheel.h"

DEFINE_int32(port, 8010, "TCP Port of this server");
DEFINE_int32(idle_timeout_s, -1,
             "Connection will be closed if there is no "
             "read/write operations during the last `idle_timeout_s'");
DEFINE_string(config, "config.json", "Path to JSON config file");
DEFINE_string(certificate, "", "Certificate file path to enable SSL (empty to disable)");
DEFINE_string(private_key, "", "Private key file path to enable SSL (empty to disable)");
DEFINE_string(ciphers, "", "Cipher suite used for SSL connections");

namespace suggest {

class HttpServiceImpl : public HttpService {
public:
    HttpServiceImpl() = default;
    ~HttpServiceImpl() override = default;

    void Echo(google::protobuf::RpcController* cntl_base,
              const HttpRequest* req,
              HttpResponse*,
              google::protobuf::Closure* done) override {
        HandleFeedRequest(cntl_base, req, done, false);
    }

    void TeamFeed(google::protobuf::RpcController* cntl_base,
                  const HttpRequest* req,
                  HttpResponse*,
                  google::protobuf::Closure* done) override {
        HandleFeedRequest(cntl_base, req, done, true);
    }

private:
    void HandleFeedRequest(google::protobuf::RpcController* cntl_base,
                           const HttpRequest* req,
                           google::protobuf::Closure* done,
                           bool is_team_mode) {
        brpc::ClosureGuard done_guard(done);
        auto* cntl = static_cast<brpc::Controller*>(cntl_base);

        // 支持浏览器/油猴脚本跨域请求
        cntl->http_response().SetHeader("Access-Control-Allow-Origin", "*");
        cntl->http_response().SetHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
        cntl->http_response().SetHeader("Access-Control-Allow-Headers", "Content-Type");

        if (cntl->http_request().method() == brpc::HTTP_METHOD_OPTIONS) {
            cntl->http_response().set_status_code(brpc::HTTP_STATUS_NO_CONTENT);
            return;
        }

        HttpResponse resp;
        Context ctx(req, &resp, is_team_mode);
        ctx.query = cntl->request_attachment().to_string();

        SuggestServer server;
        server.Init(&ctx);
        server.Exec(&ctx);

        cntl->http_response().set_content_type("application/json; charset=utf-8");
        std::string json_str;
        utils::pb_2_json(resp, json_str);

        butil::IOBufBuilder os;
        os << json_str;
        os.move_to(cntl->response_attachment());
    }
};

}  // namespace suggest

int main(int argc, char* argv[]) {
    GFLAGS_NAMESPACE::ParseCommandLineFlags(&argc, &argv, true);

    // 1. 加载全局配置
    suggest::Config::Instance().Load(FLAGS_config);

    // 2. 初始化 CF API 客户端
    suggest::CfClient::Init();

    // 3. 立即加载一次题库缓存与离线相似题倒排表
    suggest::CfProblemHandler::Load();
    suggest::ItemSimilarityTable::Load(suggest::Config::Instance().item_sim_file_path());

    // 4. 启动时间轮异步定时刷新（默认每 2 小时刷新一次，启动时不重复触发）
    TimeWheel time_wheel;
    time_wheel.initTimeWheel(1000, 1440);  // 1 秒步长，最大周期 24 小时
    time_wheel.createTimingEvent(suggest::Config::Instance().refresh_interval_ms(),
                                 suggest::CfProblemHandler::ForceRefresh, false);

    // 5. 启动 brpc HTTP 服务
    brpc::Server server;
    suggest::HttpServiceImpl http_svc;

    if (server.AddService(&http_svc, brpc::SERVER_DOESNT_OWN_SERVICE) != 0) {
        LOG(ERROR) << "Fail to add http_svc";
        return -1;
    }

    brpc::ServerOptions options;
    options.idle_timeout_sec = FLAGS_idle_timeout_s;
    if (!FLAGS_certificate.empty() && !FLAGS_private_key.empty()) {
        options.mutable_ssl_options()->default_cert.certificate = FLAGS_certificate;
        options.mutable_ssl_options()->default_cert.private_key = FLAGS_private_key;
        options.mutable_ssl_options()->ciphers = FLAGS_ciphers;
    }

    if (server.Start(FLAGS_port, &options) != 0) {
        LOG(ERROR) << "Fail to start HttpServer";
        return -1;
    }

    server.RunUntilAskedToQuit();
    time_wheel.stop();
    return 0;
}
