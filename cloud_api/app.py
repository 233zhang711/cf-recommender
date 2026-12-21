"""CF-Recommender Cloud API 主入口（模块化 FastAPI 装配层）。"""

import os
import sys
import time
import traceback

_CLOUD_API_DIR = os.path.dirname(os.path.abspath(__file__))
if _CLOUD_API_DIR not in sys.path:
    sys.path.insert(0, _CLOUD_API_DIR)

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware

from core import lifespan, metrics_collector, parse_cors_origins
from routers import auth, duels, experiments, feedback, learning, orgs, system, workspace

app = FastAPI(
    title="cf-recommender Cloud API",
    version="2.0.0",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    lifespan=lifespan,
)

_SELF_OBSERVE_PATHS = {"/api/v1/metrics", "/api/v1/metrics/prometheus"}


@app.middleware("http")
async def _metrics_middleware(request: Request, call_next):
    t0 = time.perf_counter()
    status_code = 500
    path = request.url.path
    try:
        response = await call_next(request)
        status_code = response.status_code
        if status_code >= 500:
            metrics_collector.record_error(
                request.method,
                path,
                status_code,
                f"HTTP_{status_code}",
                "Handler returned 5xx server error response",
            )
        return response
    except Exception as exc:
        metrics_collector.record_error(
            request.method,
            path,
            500,
            type(exc).__name__,
            str(exc),
            traceback.format_exc(),
        )
        raise
    finally:
        if path not in _SELF_OBSERVE_PATHS or status_code >= 500:
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            metrics_collector.record_http(path, status_code, elapsed_ms)


app.add_middleware(
    CORSMiddleware,
    allow_origins=parse_cors_origins(),
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Admin-Key"],
)

for _router_mod in (system, auth, workspace, feedback, orgs, duels, learning, experiments):
    app.include_router(_router_mod.router)
