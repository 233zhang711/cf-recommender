#include "com/context.h"
#include "constant/status.h"
#include "strategy/strategy.h"
#include "util/metricManager.h"

namespace suggest {

base::Status MetricProcessor::Exec(Context* ctx) {
    utils::g_request_count << 1;
    if (ctx != nullptr && ctx->resp_ != nullptr) {
        utils::g_feed_returned_count << ctx->resp_->feedlist_size();
    }
    return base::Status::OK;
}

}  // namespace suggest
