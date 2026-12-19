import hashlib
import logging
import uuid
from collections.abc import Mapping

import redis.asyncio as aioredis
from redis.exceptions import RedisError

logger = logging.getLogger("hookguard.idempotency")

IDEMPOTENCY_HEADERS = ("X-Idempotency-Key", "X-Webhook-Event-Id")
MAX_IDEMPOTENCY_KEY_LENGTH = 255


def build_idempotency_key(endpoint_id: uuid.UUID, idempotency_key: str) -> str:
    """Build the namespaced Redis idempotency key."""
    return f"hookguard:idem:{endpoint_id}:{idempotency_key}"


def resolve_idempotency_key(headers: Mapping[str, str], raw_body: bytes) -> str:
    """Resolve the idempotency key from headers, or fall back to raw body SHA-256."""
    for header_name in IDEMPOTENCY_HEADERS:
        if header_name in headers:
            candidate = headers[header_name].strip()
            if not candidate or len(candidate) > MAX_IDEMPOTENCY_KEY_LENGTH:
                raise ValueError(
                    f"{header_name} must be between 1 and {MAX_IDEMPOTENCY_KEY_LENGTH} characters."
                )
            if any(ord(ch) < 32 or ord(ch) == 127 for ch in candidate):
                raise ValueError(f"{header_name} must not contain control characters.")
            return candidate

    return f"sha256:{hashlib.sha256(raw_body).hexdigest()}"


async def claim_idempotency_key(
    redis_client: aioredis.Redis,
    endpoint_id: uuid.UUID,
    idempotency_key: str,
    ttl_seconds: int,
) -> bool:
    """Atomically claim an idempotency key via Redis SET NX EX.

    Returns True if newly claimed, False if already present (duplicate).
    Propagates Redis/network errors so the caller can fail closed with HTTP 503.
    """
    redis_key = build_idempotency_key(endpoint_id, idempotency_key)
    acquired = await redis_client.set(redis_key, "1", nx=True, ex=ttl_seconds)
    return bool(acquired)


async def release_idempotency_key(
    redis_client: aioredis.Redis,
    endpoint_id: uuid.UUID,
    idempotency_key: str,
) -> None:
    """Best-effort delete of a claimed idempotency key after DB persistence fails."""
    redis_key = build_idempotency_key(endpoint_id, idempotency_key)
    try:
        await redis_client.delete(redis_key)
    except (RedisError, OSError, TimeoutError) as exc:
        logger.warning("Failed to release Redis idempotency key: %s", type(exc).__name__)
