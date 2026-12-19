import random
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

import httpx

from app.core.config import Settings
from app.db.models import EventStatus, utc_now
from app.services.security import (
    SIGNATURE_HEADER,
    compute_hmac_signature,
    serialize_canonical_json,
)
from app.services.ssrf import SSRFBlockedError, validate_target_url

MAX_RESPONSE_READ_BYTES = 4096
MAX_RESPONSE_SNIPPET_CHARS = 1024
_RETRYABLE_STATUS_CODES = frozenset({408, 429})


@dataclass(slots=True)
class DeliverySnapshot:
    """Detached copy of an event claimed for outbound delivery."""

    event_id: uuid.UUID
    endpoint_id: uuid.UUID
    target_url: str
    signing_secret: str
    rate_limit_rps: int
    external_event_id: str
    payload: dict[str, Any]
    attempt_count: int
    next_attempt_number: int
    claimed_locked_at: datetime


@dataclass(slots=True)
class DeliveryOutcome:
    """Result of one delivery attempt, ready to persist in PostgreSQL."""

    new_status: EventStatus
    new_attempt_count: int
    status_code: int | None
    latency_ms: int | None
    response_body_snippet: str | None
    error_message: str | None
    next_retry_at: datetime | None


def truncate_snippet(raw_text: str | None, max_chars: int = MAX_RESPONSE_SNIPPET_CHARS) -> str | None:
    """Truncate a response body snippet to prevent bloated DB rows."""
    if not raw_text:
        return None
    if len(raw_text) <= max_chars:
        return raw_text
    return raw_text[:max_chars]


def _parse_retry_after_seconds(header_value: str | None, cap: float) -> float | None:
    if not header_value:
        return None
    try:
        seconds = int(header_value.strip())
    except ValueError:
        return None
    if seconds < 1:
        return None
    return min(float(seconds), cap)


def compute_backoff_seconds(
    attempt_count: int,
    base_seconds: float,
    max_seconds: float,
    retry_after_header: str | None = None,
) -> float:
    """Compute bounded exponential backoff with jitter (or safe Retry-After)."""
    retry_after = _parse_retry_after_seconds(retry_after_header, max_seconds)
    if retry_after is not None:
        return retry_after

    exponent = max(0, attempt_count - 1)
    capped = min(max_seconds, base_seconds * (2 ** exponent))
    return random.uniform(capped * 0.5, capped)


def _is_retryable_status(status_code: int) -> bool:
    return status_code in _RETRYABLE_STATUS_CODES or status_code >= 500


async def _read_capped_response_snippet(response: httpx.Response) -> str | None:
    chunks: list[bytes] = []
    total = 0
    async for chunk in response.aiter_bytes():
        remaining = MAX_RESPONSE_READ_BYTES - total
        if remaining <= 0:
            break
        slice_bytes = chunk[:remaining]
        chunks.append(slice_bytes)
        total += len(slice_bytes)
        if total >= MAX_RESPONSE_READ_BYTES:
            break
    if not chunks:
        return None
    decoded = b"".join(chunks).decode("utf-8", errors="replace")
    return truncate_snippet(decoded, MAX_RESPONSE_SNIPPET_CHARS)


async def deliver_event(
    http_client: httpx.AsyncClient,
    snapshot: DeliverySnapshot,
    settings: Settings,
) -> DeliveryOutcome:
    """Validate destination against SSRF rules and send one signed webhook POST."""
    new_attempt_count = snapshot.attempt_count + 1

    # Re-validate target URL at delivery time to mitigate DNS rebinding.
    try:
        target_url = await validate_target_url(
            snapshot.target_url,
            allow_local=settings.allow_local_target_urls,
        )
    except SSRFBlockedError as exc:
        return DeliveryOutcome(
            new_status=EventStatus.DLQ,
            new_attempt_count=new_attempt_count,
            status_code=None,
            latency_ms=None,
            response_body_snippet=None,
            error_message=f"SSRF blocked: {exc}",
            next_retry_at=None,
        )

    raw_bytes = serialize_canonical_json(snapshot.payload)
    signature = compute_hmac_signature(raw_bytes, snapshot.signing_secret)
    headers = {
        "Content-Type": "application/json",
        SIGNATURE_HEADER: signature,
        "X-HookGuard-Event-Id": str(snapshot.event_id),
        "X-HookGuard-Idempotency-Key": snapshot.external_event_id,
        "X-HookGuard-Attempt": str(snapshot.next_attempt_number),
    }

    start = time.perf_counter()
    try:
        async with http_client.stream(
            "POST",
            target_url,
            content=raw_bytes,
            headers=headers,
        ) as response:
            snippet = await _read_capped_response_snippet(response)
            status_code = response.status_code
            retry_after_header = response.headers.get("retry-after")
    except (httpx.TimeoutException, httpx.NetworkError, httpx.RequestError) as exc:
        latency_ms = int((time.perf_counter() - start) * 1000)
        error_msg = f"{type(exc).__name__}: delivery request failed"
        if new_attempt_count < settings.max_delivery_attempts:
            delay = compute_backoff_seconds(
                new_attempt_count,
                settings.base_backoff_seconds,
                settings.max_backoff_seconds,
            )
            return DeliveryOutcome(
                new_status=EventStatus.RETRYING,
                new_attempt_count=new_attempt_count,
                status_code=None,
                latency_ms=latency_ms,
                response_body_snippet=None,
                error_message=error_msg,
                next_retry_at=utc_now() + timedelta(seconds=delay),
            )
        return DeliveryOutcome(
            new_status=EventStatus.DLQ,
            new_attempt_count=new_attempt_count,
            status_code=None,
            latency_ms=latency_ms,
            response_body_snippet=None,
            error_message=error_msg,
            next_retry_at=None,
        )

    latency_ms = int((time.perf_counter() - start) * 1000)

    # 2xx: Delivered.
    if 200 <= status_code < 300:
        return DeliveryOutcome(
            new_status=EventStatus.DELIVERED,
            new_attempt_count=new_attempt_count,
            status_code=status_code,
            latency_ms=latency_ms,
            response_body_snippet=snippet,
            error_message=None,
            next_retry_at=None,
        )

    # 408, 429, 5xx: Retry with bounded exponential backoff + jitter.
    if _is_retryable_status(status_code):
        error_msg = f"HTTP {status_code}"
        if new_attempt_count < settings.max_delivery_attempts:
            honor_retry_after = retry_after_header if status_code in (429, 503) else None
            delay = compute_backoff_seconds(
                new_attempt_count,
                settings.base_backoff_seconds,
                settings.max_backoff_seconds,
                retry_after_header=honor_retry_after,
            )
            return DeliveryOutcome(
                new_status=EventStatus.RETRYING,
                new_attempt_count=new_attempt_count,
                status_code=status_code,
                latency_ms=latency_ms,
                response_body_snippet=snippet,
                error_message=error_msg,
                next_retry_at=utc_now() + timedelta(seconds=delay),
            )
        return DeliveryOutcome(
            new_status=EventStatus.DLQ,
            new_attempt_count=new_attempt_count,
            status_code=status_code,
            latency_ms=latency_ms,
            response_body_snippet=snippet,
            error_message=error_msg,
            next_retry_at=None,
        )

    # 3xx (redirects disabled) and other 4xx: Permanent failure straight to DLQ.
    error_label = "unexpected redirect" if 300 <= status_code < 400 else "permanent client error"
    return DeliveryOutcome(
        new_status=EventStatus.DLQ,
        new_attempt_count=new_attempt_count,
        status_code=status_code,
        latency_ms=latency_ms,
        response_body_snippet=snippet,
        error_message=f"HTTP {status_code} ({error_label})",
        next_retry_at=None,
    )
