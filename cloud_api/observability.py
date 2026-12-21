"""全栈可观测性模块：采集 FastAPI 延迟直方图/错误率/上游限流，并聚合 C++ bRPC /HttpService/Metrics 输出 JSON & Prometheus 指标。"""

import threading
import time
from collections import deque
from typing import Any, Callable, Deque, Dict, Optional, Tuple


class MetricsCollector:
    def __init__(self, max_samples: int = 2000) -> None:
        self._lock = threading.Lock()
        self._started_at = time.time()
        self._total_requests = 0
        self._total_errors = 0
        self._status_counts: Dict[str, int] = {}
        self._route_counts: Dict[str, int] = {}
        self._latencies_ms: Deque[float] = deque(maxlen=max_samples)
        self._cf_rate_limited = 0

    def record_http(self, route: str, status_code: int, latency_ms: float) -> None:
        bucket = f"{status_code // 100}xx"
        with self._lock:
            self._total_requests += 1
            if status_code >= 500:
                self._total_errors += 1
            if status_code == 429:
                self._cf_rate_limited += 1
            self._status_counts[bucket] = self._status_counts.get(bucket, 0) + 1
            self._route_counts[route] = self._route_counts.get(route, 0) + 1
            self._latencies_ms.append(max(0.0, float(latency_ms)))

    def snapshot_python(self) -> Dict[str, Any]:
        with self._lock:
            lats = sorted(self._latencies_ms)
            total = self._total_requests
            errs = self._total_errors
            status_copy = dict(self._status_counts)
            top_routes = sorted(self._route_counts.items(), key=lambda kv: -kv[1])[:12]
            rl_cnt = self._cf_rate_limited
            uptime = round(time.time() - self._started_at, 1)

        def _pct(p: float) -> float:
            if not lats:
                return 0.0
            idx = min(len(lats) - 1, int(p * len(lats)))
            return round(lats[idx], 2)

        return {
            "uptime_sec": uptime,
            "requests_total": total,
            "errors_5xx_total": errs,
            "rate_limited_429_total": rl_cnt,
            "error_rate_pct": round((errs * 100.0) / total, 2) if total > 0 else 0.0,
            "latency_p50_ms": _pct(0.50),
            "latency_p95_ms": _pct(0.95),
            "latency_p99_ms": _pct(0.99),
            "status_buckets": status_copy,
            "top_routes": [{"route": r, "count": c} for r, c in top_routes],
        }


def build_prometheus_text(py_snap: Dict[str, Any], cpp_snap: Optional[Dict[str, Any]]) -> str:
    lines = [
        "# HELP cfrec_api_requests_total Total FastAPI HTTP requests",
        "# TYPE cfrec_api_requests_total counter",
        f"cfrec_api_requests_total {py_snap.get('requests_total', 0)}",
        "# HELP cfrec_api_errors_5xx_total Total FastAPI 5xx errors",
        "# TYPE cfrec_api_errors_5xx_total counter",
        f"cfrec_api_errors_5xx_total {py_snap.get('errors_5xx_total', 0)}",
        "# HELP cfrec_api_latency_ms FastAPI request latency percentiles in milliseconds",
        "# TYPE cfrec_api_latency_ms gauge",
        f'cfrec_api_latency_ms{{quantile="0.5"}} {py_snap.get("latency_p50_ms", 0)}',
        f'cfrec_api_latency_ms{{quantile="0.95"}} {py_snap.get("latency_p95_ms", 0)}',
        f'cfrec_api_latency_ms{{quantile="0.99"}} {py_snap.get("latency_p99_ms", 0)}',
    ]

    if isinstance(cpp_snap, dict) and cpp_snap:
        tr = cpp_snap.get("traffic") or {}
        ch = cpp_snap.get("channels") or {}
        ca = cpp_snap.get("cache") or {}
        lines.extend([
            "# HELP cfrec_cpp_rss_mb C++ recommendation engine resident memory in MB",
            "# TYPE cfrec_cpp_rss_mb gauge",
            f"cfrec_cpp_rss_mb {cpp_snap.get('rss_mb', 0)}",
            "# HELP cfrec_cpp_problem_pool_size Loaded Codeforces problems in RCU snapshot",
            "# TYPE cfrec_cpp_problem_pool_size gauge",
            f"cfrec_cpp_problem_pool_size {cpp_snap.get('problem_pool_size', 0)}",
            "# HELP cfrec_cpp_elo_estimated_count Unrated regional problems enriched via Elo fitting",
            "# TYPE cfrec_cpp_elo_estimated_count gauge",
            f"cfrec_cpp_elo_estimated_count {cpp_snap.get('elo_estimated_count', 0)}",
            "# HELP cfrec_cpp_echo_p99_us C++ Echo RPC P99 latency in microseconds",
            "# TYPE cfrec_cpp_echo_p99_us gauge",
            f"cfrec_cpp_echo_p99_us {tr.get('echo_p99_us', 0)}",
            "# HELP cfrec_cpp_profile_cache_hit_rate_pct UserProfile LRU cache hit rate percentage",
            "# TYPE cfrec_cpp_profile_cache_hit_rate_pct gauge",
            f"cfrec_cpp_profile_cache_hit_rate_pct {ca.get('hit_rate_pct', 0)}",
            "# HELP cfrec_cpp_singleflight_coalesced_total Singleflight coalesced CF profile fetches",
            "# TYPE cfrec_cpp_singleflight_coalesced_total counter",
            f"cfrec_cpp_singleflight_coalesced_total {ca.get('singleflight_coalesced', 0)}",
            "# HELP cfrec_cpp_recall_channel_hits_total Recall channel hit counters",
            "# TYPE cfrec_cpp_recall_channel_hits_total counter",
            f'cfrec_cpp_recall_channel_hits_total{{channel="bitmask"}} {ch.get("bitmask_hits", 0)}',
            f'cfrec_cpp_recall_channel_hits_total{{channel="item_cf"}} {ch.get("item_cf_hits", 0)}',
            f'cfrec_cpp_recall_channel_hits_total{{channel="fallback"}} {ch.get("fallback_hits", 0)}',
            "# HELP cfrec_cpp_rerank_model_calls_total GBDT/LR online reranker inference calls",
            "# TYPE cfrec_cpp_rerank_model_calls_total counter",
            f"cfrec_cpp_rerank_model_calls_total {ch.get('rerank_model_calls', 0)}",
        ])

    return "\n".join(lines) + "\n"
