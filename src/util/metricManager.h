#pragma once

#include <bvar/bvar.h>
#include <bvar/latency_recorder.h>

#include <cstdint>

namespace utils {

// 核心流量与返回计数
inline bvar::Adder<int64_t> g_request_count;
inline bvar::Window<bvar::Adder<int64_t>> g_request_count_minute(
    "cfrec", "request_count_1m", &g_request_count, 60);
inline bvar::Adder<int64_t> g_feed_returned_count;
inline bvar::Window<bvar::Adder<int64_t>> g_feed_returned_minute(
    "cfrec", "feed_returned_1m", &g_feed_returned_count, 60);

// 端到端接口延迟直方图（微秒，支持 P50/P90/P99/P999 与 QPS）
inline bvar::LatencyRecorder g_echo_latency("cfrec", "echo");
inline bvar::LatencyRecorder g_team_latency("cfrec", "team_feed");
inline bvar::LatencyRecorder g_similar_latency("cfrec", "similar");
inline bvar::LatencyRecorder g_profile_latency("cfrec", "profile");
inline bvar::LatencyRecorder g_upsolve_latency("cfrec", "upsolve");

// 多路召回通道命中计数
inline bvar::Adder<int64_t> g_channel_bitmask_hits;
inline bvar::Adder<int64_t> g_channel_itemcf_hits;
inline bvar::Adder<int64_t> g_channel_fallback_hits;

// 用户画像 LRU + Singleflight 缓存观测
inline bvar::Adder<int64_t> g_profile_cache_hits;
inline bvar::Adder<int64_t> g_profile_cache_misses;
inline bvar::Adder<int64_t> g_profile_singleflight_coalesced;
inline bvar::Adder<int64_t> g_cf_api_errors;

// 精排模型与 A/B 实验调用计数
inline bvar::Adder<int64_t> g_rerank_model_calls;
inline bvar::Adder<int64_t> g_ab_bucket_a_calls;
inline bvar::Adder<int64_t> g_ab_bucket_b_calls;

}  // namespace utils
