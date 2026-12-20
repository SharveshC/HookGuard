import ipaddress
import uuid

import pytest

from app.services.delivery import (
    MAX_RESPONSE_SNIPPET_CHARS,
    compute_backoff_seconds,
    truncate_snippet,
)
from app.services.idempotency import build_idempotency_key, resolve_idempotency_key
from app.services.security import (
    compute_hmac_signature,
    generate_signing_secret,
    sanitize_headers,
    serialize_canonical_json,
    verify_hmac_signature,
)
from app.services.ssrf import _is_ip_allowed


def test_hmac_sign_and_verify_round_trip() -> None:
    secret = generate_signing_secret()
    assert len(secret) == 64
    raw = serialize_canonical_json({"b": 1, "a": 2})
    assert raw == b'{"a":2,"b":1}'

    sig = compute_hmac_signature(raw, secret)
    assert verify_hmac_signature(raw, secret, sig) is True
    assert verify_hmac_signature(raw, secret, sig.upper()) is False
    assert verify_hmac_signature(raw, "wrong-secret", sig) is False
    assert verify_hmac_signature(raw, secret, None) is False
    assert verify_hmac_signature(raw, secret, "md5=" + "0" * 64) is False


def test_sanitize_headers_strips_sensitive_entries() -> None:
    sanitized = sanitize_headers(
        {
            "Content-Type": "application/json",
            "Authorization": "Bearer secret",
            "Proxy-Authorization": "Basic secret",
            "Cookie": "sid=abc",
            "Set-Cookie": "sid=abc",
            "X-HookGuard-Signature": "sha256=" + "a" * 64,
            "X-API-Key": "topsecret",
            "X-Idempotency-Key": "evt_1",
        }
    )
    assert set(sanitized.keys()) == {"content-type", "x-idempotency-key"}


def test_idempotency_key_resolution_and_validation() -> None:
    eid = uuid.uuid4()
    body = b'{"ok":true}'
    assert build_idempotency_key(eid, "evt_1") == f"hookguard:idem:{eid}:evt_1"
    assert resolve_idempotency_key({"X-Idempotency-Key": "  evt_1  "}, body) == "evt_1"
    assert resolve_idempotency_key({"X-Webhook-Event-Id": "evt_2"}, body) == "evt_2"
    assert resolve_idempotency_key({}, body).startswith("sha256:")

    for bad_headers in [
        {"X-Idempotency-Key": "   "},
        {"X-Idempotency-Key": "x" * 256},
        {"X-Idempotency-Key": "evt\n1"},
    ]:
        with pytest.raises(ValueError):
            resolve_idempotency_key(bad_headers, body)


@pytest.mark.parametrize(
    ("ip_str", "allow_local", "expected"),
    [
        ("127.0.0.1", False, False),
        ("127.0.0.1", True, True),
        ("::1", False, False),
        ("::1", True, True),
        ("::ffff:127.0.0.1", False, False),
        ("::ffff:127.0.0.1", True, True),
        ("169.254.169.254", True, False),
        ("::ffff:169.254.169.254", True, False),
        ("10.0.0.1", True, False),
        ("172.16.0.5", True, False),
        ("192.168.1.10", True, False),
        ("0.0.0.0", True, False),
        ("224.0.0.1", True, False),
        ("93.184.216.34", False, True),
    ],
)
def test_ssrf_ip_policy(ip_str: str, allow_local: bool, expected: bool) -> None:
    allowed, _ = _is_ip_allowed(ipaddress.ip_address(ip_str), allow_local=allow_local)
    assert allowed is expected


def test_backoff_jitter_and_retry_after_bounds() -> None:
    delay = compute_backoff_seconds(attempt_count=3, base_seconds=2.0, max_seconds=300.0)
    assert 4.0 <= delay <= 8.0
    assert compute_backoff_seconds(1, 2.0, 30.0, retry_after_header="12") == 12.0
    assert compute_backoff_seconds(1, 2.0, 30.0, retry_after_header="999") == 30.0
    fallback = compute_backoff_seconds(1, 2.0, 30.0, retry_after_header="invalid")
    assert 1.0 <= fallback <= 2.0


def test_snippet_truncation() -> None:
    assert truncate_snippet(None) is None
    assert truncate_snippet("") is None
    assert truncate_snippet("ok") == "ok"
    assert len(truncate_snippet("x" * 5000)) == MAX_RESPONSE_SNIPPET_CHARS
