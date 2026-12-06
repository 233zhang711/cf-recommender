#include "server.h"

#include "constant/status.h"
#include "strategy/strategy.h"

namespace suggest {

base::Status SuggestServer::Init(Context* ctx) {
    (void)ctx;
    return base::Status::OK;
}

base::Status SuggestServer::Exec(Context* ctx) {
    RecallProcessor recallProcessor;
    FilterProcessor filterProcessor;
    SortProcessor sortProcessor;
    ResponseProcessor responseProcessor;
    MetricProcessor metricProcessor;

    if (recallProcessor.Exec(ctx) != base::Status::OK) {
        return base::Status::EARLY_RETURN;
    }
    if (filterProcessor.Exec(ctx) != base::Status::OK) {
        return base::Status::EARLY_RETURN;
    }
    if (sortProcessor.Exec(ctx) != base::Status::OK) {
        return base::Status::EARLY_RETURN;
    }
    responseProcessor.Exec(ctx);
    metricProcessor.Exec(ctx);
    return base::Status::OK;
}

}  // namespace suggest
