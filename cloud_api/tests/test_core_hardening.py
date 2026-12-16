"""云端核心加固模块单元测试（支持纯标准库环境与生产 .venv 环境双向运行）。"""

import asyncio
import json
import os
import sys
import types
import unittest
from unittest.mock import patch

CLOUD_API_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if CLOUD_API_DIR not in sys.path:
    sys.path.insert(0, CLOUD_API_DIR)


def _install_stubs_if_missing() -> None:
    if "fastapi" not in sys.modules:
        try:
            __import__("fastapi")
        except ImportError:
            mod = types.ModuleType("fastapi")

            class HTTPException(Exception):
                def __init__(self, status_code: int, detail: str = ""):
                    super().__init__(detail)
                    self.status_code = status_code
                    self.detail = detail

            class Request:
                pass

            mod.HTTPException = HTTPException
            mod.Request = Request
            sys.modules["fastapi"] = mod

    if "psycopg" not in sys.modules:
        try:
            __import__("psycopg")
        except ImportError:
            mod = types.ModuleType("psycopg")

            class OperationalError(Exception):
                pass

            class Connection:
                pass

            class Cursor:
                pass

            mod.OperationalError = OperationalError
            mod.Connection = Connection
            mod.Cursor = Cursor
            mod.connect = lambda *a, **kw: None
            sys.modules["psycopg"] = mod

    if "redis" not in sys.modules:
        try:
            __import__("redis")
        except ImportError:
            mod = types.ModuleType("redis")

            class Redis:
                @classmethod
                def from_url(cls, *a, **kw):
                    return cls()

            mod.Redis = Redis
            sys.modules["redis"] = mod


_install_stubs_if_missing()

from fastapi import HTTPException  # noqa: E402
import cf_gateway  # noqa: E402
import db  # noqa: E402
import duel_events  # noqa: E402
import security  # noqa: E402


class _FakeCursor:
    def __init__(self, conn):
        self.conn = conn
        self.executed = []

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False

    def execute(self, sql, params=None):
        self.executed.append((sql, params))
        self.conn.queries.append((sql, params))


class _FakeConn:
    def __init__(self, cid: int):
        self.cid = cid
        self.autocommit = True
        self.closed = False
        self.broken = False
        self.committed = 0
        self.rolled_back = 0
        self.queries = []

    def cursor(self):
        return _FakeCursor(self)

    def commit(self):
        self.committed += 1

    def rollback(self):
        self.rolled_back += 1

    def close(self):
        self.closed = True


class _FakePipeline:
    def __init__(self, store):
        self.store = store
        self.ops = []

    def incr(self, key):
        self.ops.append(("incr", key))
        return self

    def ttl(self, key):
        self.ops.append(("ttl", key))
        return self

    def execute(self):
        out = []
        for op, key in self.ops:
            if op == "incr":
                self.store[key] = self.store.get(key, 0) + 1
                out.append(self.store[key])
            elif op == "ttl":
                out.append(60 if key in self.store else -1)
        return out


class _FakeRedis:
    def __init__(self):
        self.counts = {}
        self.expired = {}
        self.published = []
        self.eval_results = []

    def pipeline(self):
        return _FakePipeline(self.counts)

    def expire(self, key, ttl):
        self.expired[key] = ttl

    def publish(self, channel, msg):
        self.published.append((channel, msg))

    def eval(self, script, numkeys, *args):
        if self.eval_results:
            val = self.eval_results.pop(0)
            if isinstance(val, Exception):
                raise val
            return val
        return 0


class TestPgConnectionPool(unittest.TestCase):
    def tearDown(self):
        db.close_pool()

    def test_reuse_and_discard_broken_connection(self):
        created = []

        def fake_connect(dsn, autocommit=True, connect_timeout=5):
            conn = _FakeConn(len(created) + 1)
            conn.autocommit = autocommit
            created.append(conn)
            return conn

        with patch.object(db.psycopg, "connect", side_effect=fake_connect):
            with db.get_db("postgresql://fake/test") as c1:
                self.assertEqual(c1.cid, 1)
            # 第二次应复用连接 1，而不是新建
            with db.get_db("postgresql://fake/test") as c2:
                self.assertEqual(c2.cid, 1)
                c2.broken = True
            self.assertTrue(created[0].closed)
            # 断连被丢弃后，第三次应新建连接 2
            with db.get_db("postgresql://fake/test") as c3:
                self.assertEqual(c3.cid, 2)
            self.assertEqual(len(created), 2)
            self.assertEqual(db.pool_stats()["idle"], 1)

    def test_tx_commit_and_rollback(self):
        created = []

        def fake_connect(dsn, autocommit=True, connect_timeout=5):
            conn = _FakeConn(len(created) + 1)
            created.append(conn)
            return conn

        with patch.object(db.psycopg, "connect", side_effect=fake_connect):
            with db.get_db_tx("postgresql://fake/test") as (conn, cur):
                self.assertFalse(conn.autocommit)
                cur.execute("UPDATE duels SET status = 'finished'")
            self.assertEqual(created[0].committed, 1)
            self.assertEqual(created[0].rolled_back, 0)
            self.assertTrue(created[0].autocommit)

            with self.assertRaises(RuntimeError):
                with db.get_db_tx("postgresql://fake/test") as (conn, cur):
                    cur.execute("UPDATE duel_ratings SET elo = elo + 20")
                    raise RuntimeError("boom")
            self.assertEqual(created[0].rolled_back, 1)
            self.assertTrue(created[0].autocommit)


class TestSecurityModule(unittest.TestCase):
    def test_rate_limit_enforces_429(self):
        r = _FakeRedis()
        security.enforce_rate_limit(r, "login", "1.2.3.4", limit=2, window_sec=60)
        security.enforce_rate_limit(r, "login", "1.2.3.4", limit=2, window_sec=60)
        with self.assertRaises(HTTPException) as ctx:
            security.enforce_rate_limit(r, "login", "1.2.3.4", limit=2, window_sec=60)
        self.assertEqual(ctx.exception.status_code, 429)

    def test_client_ip_priority(self):
        req = types.SimpleNamespace(
            headers={"X-Real-IP": "10.0.0.1", "X-Forwarded-For": "20.0.0.2, 30.0.0.3"},
            client=types.SimpleNamespace(host="127.0.0.1"),
        )
        self.assertEqual(security.get_client_ip(req), "10.0.0.1")

        req2 = types.SimpleNamespace(
            headers={"X-Forwarded-For": "20.0.0.2, 30.0.0.3"},
            client=types.SimpleNamespace(host="127.0.0.1"),
        )
        self.assertEqual(security.get_client_ip(req2), "20.0.0.2")

    def test_cors_origins_and_secret(self):
        with patch.dict(os.environ, {"CORS_ORIGINS": "http://122.51.68.31/"}, clear=False):
            origins = security.parse_cors_origins()
            self.assertIn("http://122.51.68.31", origins)
            self.assertIn("https://codeforces.com", origins)

        with patch.dict(os.environ, {"API_KEY_ENC_SECRET": "explicit-secret-xyz"}, clear=False):
            self.assertEqual(security.resolve_api_key_secret("postgresql://x"), "explicit-secret-xyz")

        with patch.dict(os.environ, {"API_KEY_ENC_SECRET": ""}, clear=False):
            self.assertEqual(security.resolve_api_key_secret("postgresql://fallback"), "postgresql://fallback")


class TestCfGateway(unittest.TestCase):
    def test_acquire_slots(self):
        r = _FakeRedis()
        r.eval_results = [0, 20, -1, RuntimeError("redis down")]
        with patch.object(cf_gateway.time, "sleep") as mock_sleep:
            self.assertTrue(cf_gateway.acquire_cf_api_slot(r))
            mock_sleep.assert_not_called()

            self.assertTrue(cf_gateway.acquire_cf_api_slot(r))
            mock_sleep.assert_called_once()

            self.assertFalse(cf_gateway.acquire_cf_api_slot(r))
            # Redis 异常时应自动降级放行
            self.assertTrue(cf_gateway.acquire_cf_api_slot(r))


class TestDuelEvents(unittest.TestCase):
    def test_publish_and_sse_terminal_initial(self):
        r = _FakeRedis()
        duel_events.publish_duel_update(r, "abc123", {"code": "ABC123", "status": "running"})
        self.assertEqual(len(r.published), 1)
        chan, body = r.published[0]
        self.assertEqual(chan, "cf:duel:chan:ABC123")
        self.assertEqual(json.loads(body)["status"], "running")

        async def _collect():
            chunks = []
            async for chunk in duel_events.iter_duel_sse_events(
                "redis://127.0.0.1:6379/1",
                "ABC123",
                {"code": "ABC123", "status": "finished"},
            ):
                chunks.append(chunk)
            return chunks

        chunks = asyncio.run(_collect())
        self.assertEqual(len(chunks), 1)
        self.assertIn("event: duel\n", chunks[0])
        self.assertIn('"status":"finished"', chunks[0])

    def test_sse_streams_pubsub_until_terminal(self):
        messages = [
            {"type": "message", "data": json.dumps({"code": "D1", "status": "running", "creator_solved": 1}, separators=(",", ":"))},
            {"type": "message", "data": json.dumps({"code": "D1", "status": "finished", "creator_solved": 2}, separators=(",", ":"))},
        ]

        class _FakePubSub:
            def subscribe(self, channel):
                self.channel = channel

            def get_message(self, ignore_subscribe_messages=True, timeout=1.0):
                return messages.pop(0) if messages else None

            def close(self):
                pass

        class _FakeClient:
            def pubsub(self, ignore_subscribe_messages=True):
                return _FakePubSub()

            def close(self):
                pass

        async def _collect():
            chunks = []
            with patch.object(duel_events.sync_redis.Redis, "from_url", return_value=_FakeClient()):
                async for chunk in duel_events.iter_duel_sse_events(
                    "redis://127.0.0.1:6379/1",
                    "D1",
                    {"code": "D1", "status": "pending"},
                    max_duration_sec=5,
                ):
                    chunks.append(chunk)
            return chunks

        chunks = asyncio.run(_collect())
        self.assertEqual(len(chunks), 3)
        self.assertIn('"status":"pending"', chunks[0])
        self.assertIn('"creator_solved":1', chunks[1])
        self.assertIn('"status":"finished"', chunks[2])


if __name__ == "__main__":
    unittest.main()
