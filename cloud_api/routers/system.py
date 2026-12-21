"""系统健康检查、指标可观测性（JSON/Prometheus）、头像代理与段位基准。"""

from fastapi import APIRouter
from core import *
from core import (
    _fetch_cf_json_gzip,
    _fetch_cf_solved_timestamps,
    _post_brpc_json,
    _push_user_notice,
    _serialize_bookmark_row,
)

router = APIRouter()

# ==================== 健康检查 ====================
@router.get("/api/v1/health")
def health():
    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT 1")
    pong = redis_client.ping()
    return {
        "status": "ok",
        "env": APP_ENV,
        "postgres": True,
        "redis": bool(pong),
        "db_pool": pool_stats(),
    }


FLYWHEEL_STATUS_PATH = os.getenv("FLYWHEEL_STATUS_PATH", "/opt/cf-recommender/flywheel_status.json")


def _read_flywheel_status() -> Optional[Dict[str, Any]]:
    try:
        if FLYWHEEL_STATUS_PATH and os.path.exists(FLYWHEEL_STATUS_PATH):
            with open(FLYWHEEL_STATUS_PATH, "r", encoding="utf-8") as fh:
                return json.load(fh)
    except Exception:
        pass
    return None


@router.get("/api/v1/metrics")
def get_system_metrics():
    py_snap = metrics_collector.snapshot_python()
    host_snap = collect_host_metrics()

    cpp_snap: Optional[Dict[str, Any]] = None
    cpp_ping_ms: Optional[float] = None
    t_cpp = time.perf_counter()
    try:
        cpp_snap = _post_brpc_json("Metrics", {}, timeout=3)
        cpp_ping_ms = round((time.perf_counter() - t_cpp) * 1000.0, 2)
    except Exception:
        cpp_snap = None

    pg_ok = True
    try:
        with get_db() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1")
    except Exception:
        pg_ok = False

    redis_ok = True
    try:
        redis_ok = bool(redis_client.ping())
    except Exception:
        redis_ok = False

    db_stats = pool_stats()
    metrics_collector.record_timeseries_point(py_snap, cpp_snap, host_snap)
    alert_eval = evaluate_alerts(
        py_snap,
        cpp_snap,
        host_snap,
        db_stats,
        redis_ok=redis_ok,
        pg_ok=pg_ok,
    )

    return {
        "env": APP_ENV,
        "timestamp_ms": int(time.time() * 1000),
        "status": alert_eval["status"],
        "alerts": alert_eval["alerts"],
        "dependencies": {
            "cpp_ok": cpp_snap is not None,
            "cpp_ping_ms": cpp_ping_ms,
            "pg_ok": pg_ok,
            "redis_ok": redis_ok,
        },
        "host": host_snap,
        "python_api": py_snap,
        "cpp_engine": cpp_snap,
        "db_pool": db_stats,
        "flywheel": _read_flywheel_status(),
        "timeseries": metrics_collector.snapshot_timeseries(),
        "recent_errors": metrics_collector.snapshot_recent_errors(30),
    }


@router.get("/api/v1/metrics/prometheus", response_class=PlainTextResponse)
def get_prometheus_metrics():
    py_snap = metrics_collector.snapshot_python()
    host_snap = collect_host_metrics()
    cpp_snap: Optional[Dict[str, Any]] = None
    try:
        cpp_snap = _post_brpc_json("Metrics", {}, timeout=3)
    except Exception:
        cpp_snap = None
    return PlainTextResponse(
        content=build_prometheus_text(py_snap, cpp_snap, host_snap),
        media_type="text/plain; version=0.0.4; charset=utf-8",
    )


AVATAR_CACHE_DIR = os.getenv("AVATAR_CACHE_DIR", "/tmp/cf_avatar_cache")
AVATAR_CACHE_TTL_SEC = 24 * 3600


@router.get("/api/v1/cf-avatar")
def proxy_cf_avatar(url: str = ""):
    raw = url.strip()
    if raw.startswith("//"):
        raw = "https:" + raw
    parsed = urllib.parse.urlparse(raw)
    if parsed.scheme not in ("http", "https") or parsed.netloc.lower() != "userpic.codeforces.org":
        raise HTTPException(status_code=400, detail="Only userpic.codeforces.org avatars are allowed")

    key_hash = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]
    bin_path = os.path.join(AVATAR_CACHE_DIR, f"{key_hash}.bin")
    meta_path = os.path.join(AVATAR_CACHE_DIR, f"{key_hash}.meta")
    try:
        if os.path.exists(bin_path) and os.path.exists(meta_path):
            age = time.time() - os.path.getmtime(bin_path)
            if age < AVATAR_CACHE_TTL_SEC:
                with open(meta_path, "r", encoding="utf-8") as mf:
                    cached_ctype = mf.read().strip() or "image/jpeg"
                with open(bin_path, "rb") as bf:
                    cached_data = bf.read()
                if cached_data:
                    return Response(
                        content=cached_data,
                        media_type=cached_ctype,
                        headers={"Cache-Control": "public, max-age=86400", "X-Avatar-Cache": "HIT"},
                    )
    except Exception:
        pass

    req = urllib.request.Request(
        raw,
        headers={"User-Agent": "cf-recommender-cloud-api/1.2", "Accept": "image/*"},
    )
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            ctype = (resp.headers.get("Content-Type") or "image/jpeg").split(";")[0].strip().lower()
            if not ctype.startswith("image/"):
                raise HTTPException(status_code=502, detail="Invalid avatar content type")
            data = resp.read(512 * 1024 + 1)
            if len(data) > 512 * 1024:
                raise HTTPException(status_code=502, detail="Avatar too large")
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=502, detail="Failed to fetch avatar")

    try:
        os.makedirs(AVATAR_CACHE_DIR, exist_ok=True)
        tmp_bin = f"{bin_path}.{secrets.token_hex(4)}.tmp"
        with open(tmp_bin, "wb") as bf:
            bf.write(data)
        os.replace(tmp_bin, bin_path)
        with open(meta_path, "w", encoding="utf-8") as mf:
            mf.write(ctype)
    except Exception:
        pass

    return Response(
        content=data,
        media_type=ctype,
        headers={"Cache-Control": "public, max-age=86400", "X-Avatar-Cache": "MISS"},
    )


@router.get("/api/v1/tier-benchmarks")
def get_tier_benchmarks():
    cache_key = "cf:tier_benchmarks:v1"
    try:
        cached = redis_client.get(cache_key)
        if cached:
            return json.loads(cached)
    except Exception:
        pass

    with get_db() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT tier_key, COUNT(*) FROM tier_samples GROUP BY tier_key")
            tier_counts = {str(r[0]): int(r[1] or 0) for r in cur.fetchall()}

            cur.execute(
                """
                SELECT tier_key, tag, sample_count, p10, p25, p50, p75, p90, p95, p99, mean_val,
                       EXTRACT(EPOCH FROM updated_at)::BIGINT
                FROM tier_benchmarks
                ORDER BY tier_key, tag
                """
            )
            rows = cur.fetchall()

    tiers: Dict[str, Dict[str, Any]] = {}
    latest_ts = 0
    for r in rows:
        tk = str(r[0])
        tag = str(r[1])
        ts = int(r[11] or 0) * 1000
        if ts > latest_ts:
            latest_ts = ts
        if tk not in tiers:
            tiers[tk] = {"sample_count": tier_counts.get(tk, int(r[2] or 0)), "tags": {}}
        tiers[tk]["tags"][tag] = {
            "n": int(r[2] or 0),
            "p10": round(float(r[3]), 1),
            "p25": round(float(r[4]), 1),
            "p50": round(float(r[5]), 1),
            "p75": round(float(r[6]), 1),
            "p90": round(float(r[7]), 1),
            "p95": round(float(r[8]), 1),
            "p99": round(float(r[9]), 1),
            "mean": round(float(r[10]), 1),
        }

    total_samples = sum(tier_counts.values())
    payload = {
        "source": "empirical" if total_samples > 0 and tiers else "none",
        "total_samples": total_samples,
        "updated_at": latest_ts,
        "tiers": tiers,
    }
    try:
        redis_client.setex(cache_key, 300, json.dumps(payload, ensure_ascii=False))
    except Exception:
        pass
    return payload


