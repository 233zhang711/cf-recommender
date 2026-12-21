"""全栈可观测性模块：宿主机指标、FastAPI 延迟/异常堆栈环、告警评估，以及 C++ bRPC 聚合 JSON & Prometheus 指标。"""

import os
import re
import shutil
import threading
import time
from collections import deque
from typing import Any, Deque, Dict, List, Optional


_SECRET_PATTERNS = [
    re.compile(r"(postgres(?:ql)?://[^\s'\"<>]+)", re.IGNORECASE),
    re.compile(r"(redis://[^\s'\"<>]+)", re.IGNORECASE),
    re.compile(r"(Bearer\s+[A-Za-z0-9._\-]+)", re.IGNORECASE),
    re.compile(r"((?:password|passwd|secret|token|api_key|admin_key)\s*[=:]\s*[^\s,'\"&]+)", re.IGNORECASE),
]


def sanitize_diagnostic_text(text: str, limit: int = 800) -> str:
    raw = str(text or "")
    for pat in _SECRET_PATTERNS:
        raw = pat.sub("[REDACTED]", raw)
    if len(raw) > limit:
        raw = "...\n" + raw[-limit:]
    return raw


def _read_proc_meminfo() -> Dict[str, int]:
    info: Dict[str, int] = {}
    try:
        with open("/proc/meminfo", "r", encoding="utf-8") as fh:
            for line in fh:
                parts = line.split(":", 1)
                if len(parts) != 2:
                    continue
                key = parts[0].strip()
                vals = parts[1].strip().split()
                if vals and vals[0].isdigit():
                    info[key] = int(vals[0])  # kB
    except Exception:
        pass
    return info


def _read_self_rss_mb() -> float:
    try:
        with open("/proc/self/status", "r", encoding="utf-8") as fh:
            for line in fh:
                if line.startswith("VmRSS:"):
                    parts = line.split()
                    if len(parts) >= 2 and parts[1].isdigit():
                        return round(int(parts[1]) / 1024.0, 1)
    except Exception:
        pass
    return 0.0


def _read_host_uptime_sec() -> float:
    try:
        with open("/proc/uptime", "r", encoding="utf-8") as fh:
            first = fh.read().strip().split()[0]
            return round(float(first), 1)
    except Exception:
        return 0.0


def collect_host_metrics() -> Dict[str, Any]:
    """零外部依赖采集 Linux 宿主机 CPU 负载、内存、磁盘、运行时间与 Python API 自身 RSS。"""
    cpu_cores = max(1, int(os.cpu_count() or 1))
    try:
        l1, l5, l15 = os.getloadavg()
    except Exception:
        l1, l5, l15 = 0.0, 0.0, 0.0

    meminfo = _read_proc_meminfo()
    mem_total_kb = meminfo.get("MemTotal", 0)
    mem_avail_kb = meminfo.get(
        "MemAvailable",
        meminfo.get("MemFree", 0) + meminfo.get("Buffers", 0) + meminfo.get("Cached", 0),
    )
    mem_used_kb = max(0, mem_total_kb - mem_avail_kb)
    mem_used_pct = round((mem_used_kb * 100.0) / mem_total_kb, 1) if mem_total_kb > 0 else 0.0

    try:
        du = shutil.disk_usage("/")
        disk_total_gb = round(du.total / (1024.0 ** 3), 2)
        disk_used_gb = round(du.used / (1024.0 ** 3), 2)
        disk_free_gb = round(du.free / (1024.0 ** 3), 2)
        disk_used_pct = round((du.used * 100.0) / du.total, 1) if du.total > 0 else 0.0
    except Exception:
        disk_total_gb = disk_used_gb = disk_free_gb = disk_used_pct = 0.0

    return {
        "cpu_cores": cpu_cores,
        "load_1m": round(float(l1), 2),
        "load_5m": round(float(l5), 2),
        "load_15m": round(float(l15), 2),
        "load_per_core": round(float(l1) / cpu_cores, 2),
        "mem_total_mb": round(mem_total_kb / 1024.0, 1),
        "mem_used_mb": round(mem_used_kb / 1024.0, 1),
        "mem_available_mb": round(mem_avail_kb / 1024.0, 1),
        "mem_used_pct": mem_used_pct,
        "disk_total_gb": disk_total_gb,
        "disk_used_gb": disk_used_gb,
        "disk_free_gb": disk_free_gb,
        "disk_used_pct": disk_used_pct,
        "host_uptime_sec": _read_host_uptime_sec(),
        "python_rss_mb": _read_self_rss_mb(),
    }


class MetricsCollector:
    def __init__(self, max_samples: int = 2000, max_errors: int = 50, max_series: int = 120) -> None:
        self._lock = threading.Lock()
        self._started_at = time.time()
        self._total_requests = 0
        self._total_errors = 0
        self._status_counts: Dict[str, int] = {}
        self._route_counts: Dict[str, int] = {}
        self._latencies_ms: Deque[float] = deque(maxlen=max_samples)
        self._cf_rate_limited = 0
        self._recent_errors: Deque[Dict[str, Any]] = deque(maxlen=max_errors)
        self._timeseries: Deque[Dict[str, Any]] = deque(maxlen=max_series)
        self._last_ts_sample_sec = 0.0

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

    def record_error(
        self,
        method: str,
        path: str,
        status_code: int,
        error_type: str,
        detail: str,
        tb_snippet: str = "",
    ) -> None:
        entry = {
            "ts_ms": int(time.time() * 1000),
            "method": str(method or "GET")[:12],
            "path": sanitize_diagnostic_text(path, limit=180),
            "status_code": int(status_code or 500),
            "error_type": str(error_type or "Error")[:64],
            "detail": sanitize_diagnostic_text(detail, limit=300),
            "traceback": sanitize_diagnostic_text(tb_snippet, limit=900) if tb_snippet else "",
        }
        with self._lock:
            self._recent_errors.append(entry)

    def snapshot_recent_errors(self, limit: int = 30) -> List[Dict[str, Any]]:
        with self._lock:
            items = list(self._recent_errors)
        items.reverse()
        return items[: max(1, int(limit))]

    def record_timeseries_point(
        self,
        py_snap: Dict[str, Any],
        cpp_snap: Optional[Dict[str, Any]],
        host_snap: Dict[str, Any],
        force: bool = False,
    ) -> None:
        now = time.time()
        with self._lock:
            if not force and (now - self._last_ts_sample_sec) < 3.0:
                return
            self._last_ts_sample_sec = now
            tr = (cpp_snap or {}).get("traffic") or {}
            self._timeseries.append(
                {
                    "ts_ms": int(now * 1000),
                    "api_p99_ms": float(py_snap.get("latency_p99_ms", 0.0)),
                    "api_err_pct": float(py_snap.get("error_rate_pct", 0.0)),
                    "api_req_total": int(py_snap.get("requests_total", 0)),
                    "cpp_ok": bool(cpp_snap is not None),
                    "cpp_rss_mb": float((cpp_snap or {}).get("rss_mb", 0.0)),
                    "cpp_p99_us": float(tr.get("echo_p99_us", 0.0)),
                    "host_mem_pct": float(host_snap.get("mem_used_pct", 0.0)),
                    "host_load_1m": float(host_snap.get("load_1m", 0.0)),
                    "host_disk_pct": float(host_snap.get("disk_used_pct", 0.0)),
                }
            )

    def snapshot_timeseries(self) -> List[Dict[str, Any]]:
        with self._lock:
            return list(self._timeseries)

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


def evaluate_alerts(
    py_snap: Dict[str, Any],
    cpp_snap: Optional[Dict[str, Any]],
    host_snap: Dict[str, Any],
    db_pool: Optional[Dict[str, Any]] = None,
    *,
    redis_ok: bool = True,
    pg_ok: bool = True,
) -> Dict[str, Any]:
    """根据主机资源、依赖连通性与核心指标自动生成可操作告警列表（Prometheus Alertmanager 语义）。"""
    alerts: List[Dict[str, Any]] = []

    def _add(level: str, code: str, title: str, detail: str, value: str) -> None:
        alerts.append(
            {
                "level": level,
                "code": code,
                "title": title,
                "detail": detail,
                "value": value,
            }
        )

    if cpp_snap is None:
        _add(
            "critical",
            "CPP_ENGINE_DOWN",
            "C++ 推荐引擎失联",
            "FastAPI 无法连通 bRPC /HttpService/Metrics，请检查 systemd/进程是否崩溃或端口是否切换。",
            "OFFLINE",
        )
    else:
        rss = float(cpp_snap.get("rss_mb", 0.0))
        if rss >= 450.0:
            _add("critical", "CPP_RSS_CRIT", "C++ 引擎内存过高", "常驻内存超过 450MB，存在 OOM 风险，建议排查缓存或重启。", f"{rss:.1f} MB")
        elif rss >= 250.0:
            _add("warn", "CPP_RSS_WARN", "C++ 引擎内存偏高", "常驻内存超过 250MB，建议关注 RCU 快照与缓存大小。", f"{rss:.1f} MB")

        if not cpp_snap.get("rerank_model_loaded"):
            _add("warn", "RERANK_MODEL_MISSING", "GBDT 精排模型未加载", "当前已自动降级为启发式融合打分，请检查 cf_rerank_model.json 路径。", "fallback")

        cf_errs = int(((cpp_snap.get("cache") or {}).get("cf_api_errors")) or 0)
        if cf_errs >= 20:
            _add("warn", "CF_UPSTREAM_ERRORS", "Codeforces 上游异常偏多", "C++ 拉取 CF 用户记录时累计多次失败，可能是 CF 波动或限流。", f"{cf_errs} 次")

    if not pg_ok:
        _add("critical", "PG_DOWN", "PostgreSQL 不可达", "数据库探活 SELECT 1 失败，用户数据与实验落盘将受影响。", "DOWN")

    if not redis_ok:
        _add("critical", "REDIS_DOWN", "Redis 不可达", "Redis ping 失败，限流、实时对战与缓存功能将降级。", "DOWN")

    if isinstance(db_pool, dict) and db_pool:
        if db_pool.get("closed"):
            _add("critical", "DB_POOL_CLOSED", "数据库连接池已关闭", "psycopg_pool 处于关闭状态。", "closed")
        else:
            waiting = int(db_pool.get("requests_waiting", 0) or 0)
            if waiting > 0:
                _add("warn", "DB_POOL_WAITING", "数据库连接池排队", "存在等待数据库连接的请求，建议关注慢查询。", f"{waiting} waiting")

    mem_pct = float(host_snap.get("mem_used_pct", 0.0))
    if mem_pct >= 90.0:
        _add("critical", "HOST_MEM_CRIT", "服务器内存告急", "宿主机内存占用 ≥ 90%，Linux OOM Killer 可能强杀核心进程。", f"{mem_pct:.1f}%")
    elif mem_pct >= 80.0:
        _add("warn", "HOST_MEM_WARN", "服务器内存偏高", "宿主机内存占用 ≥ 80%，建议及时检查各进程占用。", f"{mem_pct:.1f}%")

    disk_pct = float(host_snap.get("disk_used_pct", 0.0))
    if disk_pct >= 90.0:
        _add("critical", "HOST_DISK_CRIT", "磁盘空间告急", "根分区使用率 ≥ 90%，日志与数据库可能写入失败。", f"{disk_pct:.1f}%")
    elif disk_pct >= 80.0:
        _add("warn", "HOST_DISK_WARN", "磁盘空间偏紧", "根分区使用率 ≥ 80%，建议清理旧 release 包或缓存。", f"{disk_pct:.1f}%")

    lpc = float(host_snap.get("load_per_core", 0.0))
    if lpc >= 2.5:
        _add("critical", "HOST_CPU_CRIT", "CPU 负载过载", "1 分钟单核平均负载 ≥ 2.5，请求可能出现明显排队。", f"{host_snap.get('load_1m', 0)} / {host_snap.get('cpu_cores', 1)}c")
    elif lpc >= 1.5:
        _add("warn", "HOST_CPU_WARN", "CPU 负载偏高", "1 分钟单核平均负载 ≥ 1.5，请关注计算任务或并发流量。", f"{host_snap.get('load_1m', 0)} / {host_snap.get('cpu_cores', 1)}c")

    err_5xx = int(py_snap.get("errors_5xx_total", 0))
    err_rate = float(py_snap.get("error_rate_pct", 0.0))
    req_tot = int(py_snap.get("requests_total", 0))
    if err_rate >= 5.0 and req_tot >= 10:
        _add("critical", "API_5XX_RATE_CRIT", "API 5xx 错误率过高", "服务端错误率 ≥ 5%，请立即查看下方异常堆栈追踪定位根因。", f"{err_rate:.2f}% ({err_5xx})")
    elif err_5xx > 0:
        _add("warn", "API_5XX_SEEN", "检测到 API 5xx 异常", "进程启动以来出现过服务端 5xx 错误，建议展开异常日志排查。", f"{err_5xx} 次")

    overall = "ok"
    if any(a["level"] == "critical" for a in alerts):
        overall = "critical"
    elif any(a["level"] == "warn" for a in alerts):
        overall = "warn"

    return {"status": overall, "alerts": alerts}


def build_prometheus_text(
    py_snap: Dict[str, Any],
    cpp_snap: Optional[Dict[str, Any]],
    host_snap: Optional[Dict[str, Any]] = None,
) -> str:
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
        "# HELP cfrec_cpp_up Whether C++ recommendation engine is reachable (1=up, 0=down)",
        "# TYPE cfrec_cpp_up gauge",
        f"cfrec_cpp_up {1 if isinstance(cpp_snap, dict) and cpp_snap else 0}",
    ]

    if isinstance(host_snap, dict) and host_snap:
        lines.extend([
            "# HELP cfrec_host_load1 Host 1-minute CPU load average",
            "# TYPE cfrec_host_load1 gauge",
            f"cfrec_host_load1 {host_snap.get('load_1m', 0)}",
            "# HELP cfrec_host_memory_used_percent Host RAM usage percentage",
            "# TYPE cfrec_host_memory_used_percent gauge",
            f"cfrec_host_memory_used_percent {host_snap.get('mem_used_pct', 0)}",
            "# HELP cfrec_host_disk_used_percent Root filesystem disk usage percentage",
            "# TYPE cfrec_host_disk_used_percent gauge",
            f"cfrec_host_disk_used_percent {host_snap.get('disk_used_pct', 0)}",
            "# HELP cfrec_api_rss_mb FastAPI Python worker resident memory in MB",
            "# TYPE cfrec_api_rss_mb gauge",
            f"cfrec_api_rss_mb {host_snap.get('python_rss_mb', 0)}",
        ])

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
