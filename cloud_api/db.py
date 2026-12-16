"""线程安全 PostgreSQL 连接池与 ACID 事务封装（零额外三方依赖，基于 psycopg 3）。"""

from contextlib import contextmanager
import os
import queue
import threading
import time
from typing import Iterator, Optional, Tuple

import psycopg
from fastapi import HTTPException


class PgConnectionPool:
    """轻量级线程安全连接池：避免每次请求重建 TCP/PG 握手，并支持健康检测与断线重连。"""

    def __init__(self, dsn: str, max_size: int = 12, max_idle_sec: int = 300) -> None:
        self._dsn = dsn
        self._max_size = max(2, int(max_size))
        self._max_idle_sec = max(30, int(max_idle_sec))
        self._pool: "queue.LifoQueue[Tuple[psycopg.Connection, float]]" = queue.LifoQueue(
            maxsize=self._max_size
        )
        self._lock = threading.Lock()
        self._closed = False

    def _new_conn(self) -> psycopg.Connection:
        return psycopg.connect(self._dsn, autocommit=True, connect_timeout=5)

    def _is_usable(self, conn: psycopg.Connection, last_used: float) -> bool:
        if conn.closed or conn.broken:
            return False
        if (time.monotonic() - last_used) > self._max_idle_sec:
            try:
                with conn.cursor() as cur:
                    cur.execute("SELECT 1")
            except Exception:
                return False
        return True

    def acquire(self) -> psycopg.Connection:
        if not self._dsn:
            raise HTTPException(status_code=500, detail="DATABASE_URL not configured")
        while True:
            try:
                conn, last_used = self._pool.get_nowait()
            except queue.Empty:
                break
            if self._is_usable(conn, last_used):
                return conn
            try:
                conn.close()
            except Exception:
                pass
        return self._new_conn()

    def release(self, conn: psycopg.Connection) -> None:
        if self._closed or conn.closed or conn.broken:
            try:
                conn.close()
            except Exception:
                pass
            return
        try:
            if not conn.autocommit:
                conn.rollback()
                conn.autocommit = True
            self._pool.put_nowait((conn, time.monotonic()))
        except Exception:
            try:
                conn.close()
            except Exception:
                pass

    def close_all(self) -> None:
        with self._lock:
            self._closed = True
        while True:
            try:
                conn, _ = self._pool.get_nowait()
            except queue.Empty:
                break
            try:
                conn.close()
            except Exception:
                pass

    def stats(self) -> dict:
        return {
            "idle": self._pool.qsize(),
            "max_size": self._max_size,
            "closed": self._closed,
        }


_pool_lock = threading.Lock()
_global_pool: Optional[PgConnectionPool] = None


def _get_pool(dsn: Optional[str] = None) -> PgConnectionPool:
    global _global_pool
    effective_dsn = dsn or os.getenv("DATABASE_URL", "")
    if not effective_dsn:
        raise HTTPException(status_code=500, detail="DATABASE_URL not configured")
    if _global_pool is not None and not _global_pool._closed and _global_pool._dsn == effective_dsn:
        return _global_pool
    with _pool_lock:
        if _global_pool is None or _global_pool._closed or _global_pool._dsn != effective_dsn:
            max_conns = int(os.getenv("DB_POOL_MAX_SIZE", "12") or "12")
            _global_pool = PgConnectionPool(effective_dsn, max_size=max_conns)
        return _global_pool


@contextmanager
def get_db(dsn: Optional[str] = None) -> Iterator[psycopg.Connection]:
    """借出一条池化连接（autocommit=True），退出时自动归还连接池。"""
    pool = _get_pool(dsn)
    conn = pool.acquire()
    try:
        yield conn
    except psycopg.OperationalError:
        try:
            conn.close()
        except Exception:
            pass
        raise
    finally:
        pool.release(conn)


@contextmanager
def get_db_tx(dsn: Optional[str] = None) -> Iterator[Tuple[psycopg.Connection, psycopg.Cursor]]:
    """借出一条池化连接并开启完整 ACID 事务（用于 Duel 结算、组织权限变更等关键多步写入）。"""
    pool = _get_pool(dsn)
    conn = pool.acquire()
    try:
        conn.autocommit = False
        with conn.cursor() as cur:
            yield conn, cur
        conn.commit()
    except Exception:
        try:
            conn.rollback()
        except Exception:
            pass
        raise
    finally:
        try:
            conn.autocommit = True
        except Exception:
            try:
                conn.close()
            except Exception:
                pass
        pool.release(conn)


def close_pool() -> None:
    global _global_pool
    with _pool_lock:
        if _global_pool is not None:
            _global_pool.close_all()
            _global_pool = None


def pool_stats() -> dict:
    if _global_pool is None:
        return {"idle": 0, "max_size": 0, "closed": True}
    return _global_pool.stats()
