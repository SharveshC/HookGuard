from functools import lru_cache
from typing import Literal

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Typed application settings loaded from environment variables and `.env`."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    app_name: str = "HookGuard"
    app_env: Literal["development", "staging", "production"] = "development"
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] = "INFO"
    sql_echo: bool = False

    # Required DSNs: missing or invalid values fail fast on startup.
    database_url: SecretStr
    redis_url: SecretStr

    # Ingestion protection and idempotency defaults.
    max_payload_bytes: int = Field(default=1_048_576, gt=0, le=10_485_760)
    default_idempotency_ttl_seconds: int = Field(default=86_400, gt=0, le=604_800)

    # Delivery worker, retry policy, and outbound security.
    worker_poll_interval_seconds: float = Field(default=1.0, gt=0, le=60.0)
    worker_batch_size: int = Field(default=20, ge=1, le=500)
    worker_concurrency: int = Field(default=10, ge=1, le=200)
    worker_lease_timeout_seconds: float = Field(default=30.0, gt=0, le=600.0)
    delivery_timeout_seconds: float = Field(default=10.0, gt=0, le=60.0)
    max_delivery_attempts: int = Field(default=5, ge=1, le=20)
    base_backoff_seconds: float = Field(default=2.0, gt=0, le=300.0)
    max_backoff_seconds: float = Field(default=300.0, gt=0, le=86_400.0)
    allow_local_target_urls: bool = False

    # Connection pool and readiness probe tuning.
    db_pool_size: int = Field(default=5, ge=1, le=50)
    db_max_overflow: int = Field(default=10, ge=0, le=100)
    healthcheck_timeout_seconds: float = Field(default=2.0, gt=0, le=30.0)

    # Optional management API authentication & explicit CORS origins.
    admin_api_key: SecretStr | None = None
    cors_allowed_origins: str = ""

    @field_validator("admin_api_key", mode="before")
    @classmethod
    def normalize_admin_api_key(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @field_validator("cors_allowed_origins")
    @classmethod
    def validate_cors_origins(cls, value: str) -> str:
        origins = [item.strip() for item in value.split(",") if item.strip()]
        if "*" in origins:
            raise ValueError("CORS_ALLOWED_ORIGINS must not contain wildcard '*'.")
        return ",".join(origins)

    @property
    def parsed_cors_origins(self) -> list[str]:
        return [item.strip() for item in self.cors_allowed_origins.split(",") if item.strip()]

    @field_validator("database_url")
    @classmethod
    def validate_database_url(cls, value: SecretStr) -> SecretStr:
        raw = value.get_secret_value()
        if not raw.startswith("postgresql+asyncpg://"):
            raise ValueError("DATABASE_URL must use the 'postgresql+asyncpg://' scheme.")
        return value

    @field_validator("redis_url")
    @classmethod
    def validate_redis_url(cls, value: SecretStr) -> SecretStr:
        raw = value.get_secret_value()
        if not raw.startswith(("redis://", "rediss://")):
            raise ValueError("REDIS_URL must use the 'redis://' or 'rediss://' scheme.")
        return value


@lru_cache
def get_settings() -> Settings:
    """Return the cached singleton Settings instance."""
    return Settings()
