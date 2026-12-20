import hmac

import redis.asyncio as aioredis
from fastapi import Depends, Header, HTTPException, Request, status

from app.core.config import Settings, get_settings


def get_redis(request: Request) -> aioredis.Redis:
    """Return the shared async Redis client initialized during app lifespan."""
    return request.app.state.redis


def require_admin_api_key(
    x_api_key: str | None = Header(default=None, alias="X-API-Key"),
    settings: Settings = Depends(get_settings),
) -> None:
    """Enforce X-API-Key on management routes when ADMIN_API_KEY is configured.

    Blank or whitespace-only ADMIN_API_KEY disables authentication for local dev.
    Compares UTF-8 bytes with hmac.compare_digest() so non-ASCII headers return 401.
    """
    configured = settings.admin_api_key
    if configured is None:
        return
    expected = configured.get_secret_value().strip()
    if not expected:
        return

    if not x_api_key:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing X-API-Key header.",
            headers={"WWW-Authenticate": "ApiKey"},
        )

    if not hmac.compare_digest(expected.encode("utf-8"), x_api_key.encode("utf-8")):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid X-API-Key header.",
            headers={"WWW-Authenticate": "ApiKey"},
        )
