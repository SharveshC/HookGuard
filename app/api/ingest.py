import json
import logging
import uuid
from typing import Any

import redis.asyncio as aioredis
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse
from redis.exceptions import RedisError
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_redis
from app.core.config import Settings, get_settings
from app.db.database import get_db
from app.db.models import Endpoint, Event, EventStatus
from app.schemas.ingest import IngestResponse
from app.services.idempotency import (
    claim_idempotency_key,
    release_idempotency_key,
    resolve_idempotency_key,
)
from app.services.security import (
    SIGNATURE_HEADER,
    sanitize_headers,
    verify_hmac_signature,
)

logger = logging.getLogger("hookguard.ingest")

router = APIRouter(prefix="/ingest", tags=["ingest"])


def _check_content_length(request: Request, max_bytes: int) -> None:
    content_length = request.headers.get("content-length")
    if content_length is None:
        return
    try:
        declared_length = int(content_length)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid Content-Length header.",
        ) from exc
    if declared_length < 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid Content-Length header.",
        )
    if declared_length > max_bytes:
        raise HTTPException(
            status_code=413,
            detail="Request payload exceeds maximum allowed size.",
        )


async def _read_bounded_body(request: Request, max_bytes: int) -> bytes:
    chunks: list[bytes] = []
    total_bytes = 0
    async for chunk in request.stream():
        total_bytes += len(chunk)
        if total_bytes > max_bytes:
            raise HTTPException(
                status_code=413,
                detail="Request payload exceeds maximum allowed size.",
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _reject_non_standard_json_constant(token: str) -> Any:
    raise ValueError(f"Non-standard JSON constant not allowed: {token}")


def _parse_strict_json_object(raw_body: bytes) -> dict[str, Any]:
    try:
        decoded = raw_body.decode("utf-8")
        parsed = json.loads(decoded, parse_constant=_reject_non_standard_json_constant)
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Malformed JSON payload.",
        ) from exc

    if not isinstance(parsed, dict):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="JSON payload must be an object.",
        )
    return parsed


@router.post("/{endpoint_id}", response_model=IngestResponse)
async def ingest_webhook(
    endpoint_id: uuid.UUID,
    request: Request,
    db: AsyncSession = Depends(get_db),
    redis_client: aioredis.Redis = Depends(get_redis),
    settings: Settings = Depends(get_settings),
) -> JSONResponse:
    """Validate, deduplicate, and persist an inbound webhook event."""
    # 1. Fast-path Content-Length check before DB work or body buffering.
    _check_content_length(request, settings.max_payload_bytes)

    # 2. Reject unknown/inactive endpoints before streaming body into RAM.
    endpoint = await db.get(Endpoint, endpoint_id)
    if endpoint is None or not endpoint.is_active:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Endpoint not found or inactive.",
        )

    # 3. Stream raw bytes with hard cap to prevent unbounded memory usage.
    raw_body = await _read_bounded_body(request, settings.max_payload_bytes)

    # 4. Verify HMAC-SHA256 signature before JSON parsing or touching Redis.
    signature_header = request.headers.get(SIGNATURE_HEADER)
    if not verify_hmac_signature(raw_body, endpoint.signing_secret, signature_header):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or invalid webhook signature.",
        )

    # 5. Strictly parse UTF-8 JSON object payload.
    payload = _parse_strict_json_object(raw_body)

    # 6. Resolve idempotency key (header or raw-body SHA-256 fallback).
    try:
        idempotency_key = resolve_idempotency_key(request.headers, raw_body)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc

    # 7. Atomically claim idempotency key in Redis (fail closed on outage).
    try:
        claimed = await claim_idempotency_key(
            redis_client=redis_client,
            endpoint_id=endpoint.id,
            idempotency_key=idempotency_key,
            ttl_seconds=endpoint.idempotency_ttl_seconds,
        )
    except (RedisError, OSError, TimeoutError) as exc:
        logger.warning("Redis idempotency check failed: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Idempotency store unavailable.",
        ) from exc

    if not claimed:
        duplicate_resp = IngestResponse(
            event_id=None,
            status="duplicate",
            idempotency_key=idempotency_key,
        )
        return JSONResponse(
            status_code=status.HTTP_200_OK,
            content=duplicate_resp.model_dump(mode="json"),
        )

    # 8. Persist event in PostgreSQL with rollback + Redis key release on failure.
    event = Event(
        endpoint_id=endpoint.id,
        external_event_id=idempotency_key,
        raw_headers=sanitize_headers(request.headers),
        raw_payload=payload,
        status=EventStatus.PENDING,
    )
    db.add(event)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        duplicate_resp = IngestResponse(
            event_id=None,
            status="duplicate",
            idempotency_key=idempotency_key,
        )
        return JSONResponse(
            status_code=status.HTTP_200_OK,
            content=duplicate_resp.model_dump(mode="json"),
        )
    except (SQLAlchemyError, OSError) as exc:
        await db.rollback()
        await release_idempotency_key(redis_client, endpoint.id, idempotency_key)
        logger.warning("Event persistence failed: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Event persistence failed; please retry.",
        ) from exc

    # 9. Return 202 Accepted without blocking on downstream delivery.
    accepted_resp = IngestResponse(
        event_id=event.id,
        status="accepted",
        idempotency_key=idempotency_key,
    )
    return JSONResponse(
        status_code=status.HTTP_202_ACCEPTED,
        content=accepted_resp.model_dump(mode="json"),
    )
