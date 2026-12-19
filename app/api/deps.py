import redis.asyncio as aioredis
from fastapi import Request


def get_redis(request: Request) -> aioredis.Redis:
    """Return the shared async Redis client initialized during app lifespan."""
    return request.app.state.redis
