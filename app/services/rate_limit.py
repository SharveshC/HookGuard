import logging
import random
import time
import uuid

import redis.asyncio as aioredis
from redis.exceptions import RedisError

logger = logging.getLogger("hookguard.rate_limit")

_WINDOW_TTL_SECONDS = 2
_RATE_LIMIT_LUA = """
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return count
"""


def build_rate_limit_key(endpoint_id: uuid.UUID, epoch_second: int | None = None) -> str:
    """Build per-endpoint fixed-window Redis rate limit key."""
    bucket = int(time.time()) if epoch_second is None else epoch_second
    return f"hookguard:rl:{endpoint_id}:{bucket}"


async def check_endpoint_rate_limit(
    redis_client: aioredis.Redis,
    endpoint_id: uuid.UUID,
    rate_limit_rps: int,
) -> tuple[bool, float]:
    """Atomically consume 1 token for the current second window.

    Returns `(allowed, defer_seconds)`.
    If Redis is unavailable, defers safely rather than flooding downstream.
    """
    key = build_rate_limit_key(endpoint_id)
    try:
        count = int(await redis_client.eval(_RATE_LIMIT_LUA, 1, key, _WINDOW_TTL_SECONDS))
    except (RedisError, OSError, TimeoutError) as exc:
        logger.warning("Redis rate-limit check failed (%s); deferring event.", type(exc).__name__)
        return False, 2.0 + random.uniform(0.0, 0.5)

    if count <= rate_limit_rps:
        return True, 0.0

    return False, 1.0 + random.uniform(0.0, 0.5)
