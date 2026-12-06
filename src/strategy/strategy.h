#pragma once
#include "com/baseStrategy.h"
#include "constant/status.h"

namespace suggest {

class RecallProcessor : public BaseStrategy {
public:
    base::Status Exec(Context* ctx) override;
};

class FilterProcessor : public BaseStrategy {
public:
    base::Status Exec(Context* ctx) override;
};

class SortProcessor : public BaseStrategy {
public:
    base::Status Exec(Context* ctx) override;
};

class ResponseProcessor : public BaseStrategy {
public:
    base::Status Exec(Context* ctx) override;
};

class MetricProcessor : public BaseStrategy {
public:
    base::Status Exec(Context* ctx) override;
};

}  // namespace suggest
