import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import redis.asyncio as aioredis
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from redis.exceptions import RedisError
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.api.endpoints import router as endpoints_router
from app.api.events import router as events_router
from app.api.ingest import router as ingest_router
from app.api.schema_patches import router as schema_patches_router
from app.api.stats import router as stats_router
from app.core.config import get_settings
from app.db import models  # noqa: F401 - register ORM models on Base.metadata
from app.db.database import Base, engine

settings = get_settings()

logging.basicConfig(
    level=settings.log_level,
    format="%(asctime)s %(levelname)s %(name)s - %(message)s",
)
logger = logging.getLogger("hookguard")


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Manage database schema initialization and Redis connection lifecycle."""
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    logger.info("Database schema initialized.")

    app.state.redis = aioredis.from_url(
        settings.redis_url.get_secret_value(),
        decode_responses=True,
        socket_connect_timeout=settings.healthcheck_timeout_seconds,
        socket_timeout=settings.healthcheck_timeout_seconds,
    )

    try:
        yield
    finally:
        await app.state.redis.aclose()
        await engine.dispose()
        logger.info("Database and Redis connections closed.")


_is_prod = settings.app_env == "production"

app = FastAPI(
    title=settings.app_name,
    version="0.6.0",
    lifespan=lifespan,
    docs_url=None if _is_prod else "/docs",
    redoc_url=None if _is_prod else "/redoc",
    openapi_url=None if _is_prod else "/openapi.json",
)

if settings.parsed_cors_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.parsed_cors_origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "PATCH", "OPTIONS"],
        allow_headers=["Content-Type", "X-API-Key"],
    )

app.include_router(endpoints_router)
app.include_router(events_router)
app.include_router(schema_patches_router)
app.include_router(stats_router)
app.include_router(ingest_router)


async def _check_postgres() -> bool:
    try:
        async with asyncio.timeout(settings.healthcheck_timeout_seconds):
            async with engine.connect() as conn:
                await conn.execute(text("SELECT 1"))
        return True
    except (SQLAlchemyError, OSError, TimeoutError) as exc:
        logger.warning("PostgreSQL health check failed: %s", type(exc).__name__)
        return False


async def _check_redis(redis_client: aioredis.Redis) -> bool:
    try:
        async with asyncio.timeout(settings.healthcheck_timeout_seconds):
            pong = await redis_client.ping()
        return bool(pong)
    except (RedisError, OSError, TimeoutError) as exc:
        logger.warning("Redis health check failed: %s", type(exc).__name__)
        return False


@app.get("/health", tags=["system"])
async def health_check(request: Request) -> JSONResponse:
    """Report dependency readiness without exposing connection details or traces."""
    postgres_ok, redis_ok = await asyncio.gather(
        _check_postgres(),
        _check_redis(request.app.state.redis),
    )
    overall_ok = postgres_ok and redis_ok
    payload: dict[str, Any] = {
        "status": "ok" if overall_ok else "degraded",
        "postgres": postgres_ok,
        "redis": redis_ok,
    }
    return JSONResponse(status_code=200 if overall_ok else 503, content=payload)
