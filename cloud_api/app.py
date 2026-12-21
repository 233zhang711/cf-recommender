"""CF-Recommender Cloud API 主入口（模块化 FastAPI 装配层）。"""

import os
import sys
import time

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


@app.middleware("http")
async def _metrics_middleware(request: Request, call_next):
    t0 = time.perf_counter()
    status_code = 500
    try:
        response = await call_next(request)
        status_code = response.status_code
        return response
    finally:
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        metrics_collector.record_http(request.url.path, status_code, elapsed_ms)


app.add_middleware(
    CORSMiddleware,
    allow_origins=parse_cors_origins(),
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Admin-Key"],
)

for _router_mod in (system, auth, workspace, feedback, orgs, duels, learning, experiments):
    app.include_router(_router_mod.router)
