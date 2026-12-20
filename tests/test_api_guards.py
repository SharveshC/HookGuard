import uuid
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.testclient import TestClient
from pydantic import SecretStr, ValidationError

from app.api.deps import get_redis, require_admin_api_key
from app.core.config import Settings, get_settings
from app.db.database import get_db
from app.db.models import Endpoint, Event, EventStatus, SchemaPatch, SchemaPatchStatus
from app.main import app


def _make_settings(
    *,
    admin_api_key: str | None = None,
    cors_allowed_origins: str = "",
    allow_local_target_urls: bool = False,
) -> Settings:
    return Settings(
        _env_file=None,
        database_url="postgresql+asyncpg://test:test@127.0.0.1:5433/hookguard_test",
        redis_url="redis://:test@127.0.0.1:6379/0",
        admin_api_key=admin_api_key,
        cors_allowed_origins=cors_allowed_origins,
        allow_local_target_urls=allow_local_target_urls,
    )


class _FakeResult:
    def __init__(self, scalar=None, rows=None):
        self._scalar = scalar
        self._rows = rows or []

    def scalar_one(self):
        return self._scalar

    def scalar_one_or_none(self):
        return self._scalar

    def all(self):
        return self._rows


class _FakeDB:
    def __init__(self, objects: dict | None = None, execute_results: list[_FakeResult] | None = None):
        self.objects = objects or {}
        self._execute_results = list(execute_results or [])
        self.committed = False

    async def get(self, model, pk):
        return self.objects.get((model, pk))

    async def execute(self, stmt):
        return self._execute_results.pop(0)

    async def commit(self):
        self.committed = True

    async def refresh(self, obj):
        return None


@pytest.fixture
def client():
    # Intentionally do NOT use `with TestClient(app)` so lifespan never connects to live DB/Redis.
    test_client = TestClient(app)
    try:
        yield test_client
    finally:
        app.dependency_overrides.clear()


def test_config_normalizes_blank_admin_key_and_rejects_wildcard_cors() -> None:
    assert _make_settings(admin_api_key="").admin_api_key is None
    assert _make_settings(admin_api_key="   ").admin_api_key is None
    assert _make_settings(admin_api_key="secret-123").admin_api_key == SecretStr("secret-123")

    cfg = _make_settings(cors_allowed_origins=" http://localhost:5173 , http://127.0.0.1:5173 ")
    assert cfg.parsed_cors_origins == ["http://localhost:5173", "http://127.0.0.1:5173"]

    with pytest.raises(ValidationError, match="wildcard"):
        _make_settings(cors_allowed_origins="http://localhost:5173,*")


def test_require_admin_api_key_unicode_returns_401_not_500() -> None:
    cfg = _make_settings(admin_api_key="ascii-secret")
    with pytest.raises(HTTPException) as exc_info:
        require_admin_api_key(x_api_key="clé-секрет", settings=cfg)
    assert exc_info.value.status_code == 401


def test_admin_api_key_guards_api_routes_and_exempts_health_and_ingest(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_db = _FakeDB(execute_results=[_FakeResult(rows=[]), _FakeResult(scalar=0), _FakeResult(scalar=0), _FakeResult(scalar=0)])
    fake_redis = AsyncMock()
    fake_redis.ping.return_value = True

    monkeypatch.setattr("app.main._check_postgres", AsyncMock(return_value=True))
    app.dependency_overrides[get_settings] = lambda: _make_settings(admin_api_key="top-secret")
    app.dependency_overrides[get_db] = lambda: fake_db
    app.dependency_overrides[get_redis] = lambda: fake_redis
    app.state.redis = fake_redis

    try:
        # Missing key -> 401
        r_missing = client.get("/api/stats")
        assert r_missing.status_code == 401
        assert r_missing.headers.get("www-authenticate") == "ApiKey"

        # Wrong key -> 401
        r_wrong = client.get("/api/stats", headers={"X-API-Key": "wrong"})
        assert r_wrong.status_code == 401

        # Raw non-ASCII bytes header (Latin-1 decoded by Starlette) -> 401 (never 500)
        r_non_ascii = client.get("/api/stats", headers=[(b"x-api-key", b"\xe9\xe8")])
        assert r_non_ascii.status_code == 401

        # Valid key -> 200 with all 6 EventStatus keys initialized to 0
        r_ok = client.get("/api/stats", headers={"X-API-Key": "top-secret"})
        assert r_ok.status_code == 200
        body = r_ok.json()
        assert set(body["events_by_status"].keys()) == {s.value for s in EventStatus}
        assert all(v == 0 for v in body["events_by_status"].values())

        # /ingest is NOT blocked by admin API key (hits DB lookup -> 404 for unknown endpoint)
        r_ingest = client.post(f"/ingest/{uuid.uuid4()}", content=b"{}")
        assert r_ingest.status_code == 404

        # /health stays exempt from admin API key
        r_health = client.get("/health")
        assert r_health.status_code in (200, 503)
        assert "postgres" in r_health.json() and "redis" in r_health.json()
    finally:
        if hasattr(app.state, "redis"):
            delattr(app.state, "redis")


def test_patch_endpoint_rejects_ssrf_target_url(client: TestClient) -> None:
    ep_id = uuid.uuid4()
    ep = Endpoint(
        id=ep_id,
        name="ep",
        target_url="https://example.com/hook",
        signing_secret="s" * 32,
        expected_schema={},
        rate_limit_rps=10,
        idempotency_ttl_seconds=3600,
        is_active=True,
    )
    app.dependency_overrides[get_settings] = lambda: _make_settings(allow_local_target_urls=False)
    app.dependency_overrides[get_db] = lambda: _FakeDB(objects={(Endpoint, ep_id): ep})

    resp = client.patch(f"/api/endpoints/{ep_id}", json={"target_url": "http://127.0.0.1:9000/hook"})
    assert resp.status_code == 400
    assert "target_url" in resp.json()["detail"].lower()


def test_replay_quarantined_without_approved_patch_returns_409(client: TestClient) -> None:
    ep_id = uuid.uuid4()
    ev_id = uuid.uuid4()
    ep = Endpoint(
        id=ep_id,
        name="ep",
        target_url="https://example.com/hook",
        signing_secret="s" * 32,
        expected_schema={"type": "object", "required": ["amount"], "properties": {"amount": {"type": "integer"}}},
        rate_limit_rps=10,
        idempotency_ttl_seconds=3600,
        is_active=True,
    )
    ev = Event(
        id=ev_id,
        endpoint_id=ep_id,
        external_event_id="evt_q1",
        raw_headers={},
        raw_payload={"order_amount": "1200"},
        patched_payload=None,
        status=EventStatus.QUARANTINED,
        attempt_count=0,
    )
    app.dependency_overrides[get_settings] = lambda: _make_settings()
    app.dependency_overrides[get_db] = lambda: _FakeDB(
        objects={(Endpoint, ep_id): ep},
        execute_results=[_FakeResult(scalar=ev)],
    )

    resp = client.post(f"/api/events/{ev_id}/replay")
    assert resp.status_code == 409
    assert "approved" in resp.json()["detail"].lower()


def test_duplicate_approve_and_reject_return_409(client: TestClient) -> None:
    patch_id = uuid.uuid4()
    approved_patch = SchemaPatch(
        id=patch_id,
        endpoint_id=uuid.uuid4(),
        schema_fingerprint="a" * 64,
        field_mapping={},
        drift_report=[],
        operations=[],
        is_safe_auto_apply=True,
        status=SchemaPatchStatus.APPROVED,
        approved=True,
    )
    app.dependency_overrides[get_settings] = lambda: _make_settings()
    app.dependency_overrides[get_db] = lambda: _FakeDB(
        execute_results=[_FakeResult(scalar=approved_patch)]
    )
    r_approve = client.post(f"/api/schema-patches/{patch_id}/approve", json={})
    assert r_approve.status_code == 409

    app.dependency_overrides[get_db] = lambda: _FakeDB(
        execute_results=[_FakeResult(scalar=approved_patch)]
    )
    r_reject = client.post(f"/api/schema-patches/{patch_id}/reject")
    assert r_reject.status_code == 409


def test_cross_endpoint_preview_returns_404(client: TestClient) -> None:
    patch_ep_id = uuid.uuid4()
    other_ep_id = uuid.uuid4()
    patch_id = uuid.uuid4()
    other_ev_id = uuid.uuid4()

    patch = SchemaPatch(
        id=patch_id,
        endpoint_id=patch_ep_id,
        schema_fingerprint="b" * 64,
        field_mapping={},
        drift_report=[],
        operations=[],
        is_safe_auto_apply=False,
        status=SchemaPatchStatus.PENDING_REVIEW,
        approved=False,
    )
    patch_ep = Endpoint(
        id=patch_ep_id,
        name="ep-a",
        target_url="https://example.com/a",
        signing_secret="s" * 32,
        expected_schema={},
        rate_limit_rps=10,
        idempotency_ttl_seconds=3600,
        is_active=True,
    )
    other_ev = Event(
        id=other_ev_id,
        endpoint_id=other_ep_id,
        external_event_id="evt_other",
        raw_headers={},
        raw_payload={"x": 1},
        patched_payload=None,
        status=EventStatus.QUARANTINED,
        attempt_count=0,
    )

    app.dependency_overrides[get_settings] = lambda: _make_settings()
    app.dependency_overrides[get_db] = lambda: _FakeDB(
        objects={
            (SchemaPatch, patch_id): patch,
            (Endpoint, patch_ep_id): patch_ep,
            (Event, other_ev_id): other_ev,
        }
    )

    resp = client.post(f"/api/schema-patches/{patch_id}/preview", json={"event_id": str(other_ev_id)})
    assert resp.status_code == 404


def test_cors_allows_explicit_origin_only() -> None:
    cfg = _make_settings(cors_allowed_origins="http://localhost:5173")
    mini = FastAPI()
    mini.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.parsed_cors_origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "PATCH", "OPTIONS"],
        allow_headers=["Content-Type", "X-API-Key"],
    )

    @mini.get("/api/ping")
    def ping() -> dict[str, str]:
        return {"ok": "true"}

    tc = TestClient(mini)
    allowed = tc.options(
        "/api/ping",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "X-API-Key",
        },
    )
    assert allowed.headers.get("access-control-allow-origin") == "http://localhost:5173"

    blocked = tc.options(
        "/api/ping",
        headers={
            "Origin": "https://evil.example.com",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert blocked.headers.get("access-control-allow-origin") is None
