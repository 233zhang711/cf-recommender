#include <cmath>

#include "com/context.h"
#include "constant/status.h"
#include "strategy/strategy.h"

namespace suggest {

base::Status ResponseProcessor::Exec(Context* ctx) {
    if (ctx == nullptr || ctx->resp_ == nullptr || !ctx->cf_problems) {
        return base::EARLY_RETURN;
    }

    const auto& problems = ctx->cf_problems->GetProblems();
    ctx->resp_->set_rating(ctx->rating);

    for (size_t idx : ctx->selected_indices) {
        if (idx >= problems.size()) {
            continue;
        }
        auto* feed = ctx->resp_->mutable_feedlist()->Add();
        feed->CopyFrom(*problems[idx]);

        auto prob_it = ctx->selected_solve_probs.find(idx);
        if (prob_it != ctx->selected_solve_probs.end()) {
            feed->set_solve_prob(std::round(prob_it->second * 100.0) / 100.0);
        }
        auto reason_it = ctx->selected_reasons.find(idx);
        if (reason_it != ctx->selected_reasons.end()) {
            feed->set_reason(reason_it->second);
        }
    }

    return base::Status::OK;
}

}  // namespace suggest
