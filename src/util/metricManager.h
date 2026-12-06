#pragma once
#include <bvar/bvar.h>
#include <bvar/multi_dimension.h>

namespace utils {
inline bvar::Adder<int> g_request_count;
inline bvar::Window<bvar::Adder<int>> g_request_count_minute("metric", "request_count_1m", &g_request_count, 60);
inline bvar::Adder<int> g_feed_returned_count;
inline bvar::Window<bvar::Adder<int>> g_feed_returned_minute("metric", "feed_returned_1m", &g_feed_returned_count, 60);
}  // namespace utils
