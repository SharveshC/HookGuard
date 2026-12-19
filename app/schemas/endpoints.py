import uuid
from datetime import datetime
from typing import Any
from urllib.parse import urlparse

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.db.models import DriftMode
from app.services.schema_drift import validate_schema_definition


def _validate_http_url(value: str) -> str:
    cleaned = value.strip()
    if any(ch.isspace() or ord(ch) < 32 for ch in cleaned):
        raise ValueError("target_url must not contain whitespace or control characters.")
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("target_url must use the http or https scheme with a valid host.")
    return cleaned


class EndpointCreate(BaseModel):
    """Payload to register a new downstream webhook endpoint."""

    name: str = Field(min_length=1, max_length=255)
    target_url: str = Field(min_length=1, max_length=2048)
    signing_secret: str | None = Field(default=None, min_length=16, max_length=255)
    expected_schema: dict[str, Any] = Field(default_factory=dict)
    rate_limit_rps: int = Field(default=10, gt=0, le=10_000)
    drift_mode: DriftMode = DriftMode.QUARANTINE
    idempotency_ttl_seconds: int | None = Field(default=None, gt=0, le=604_800)

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("name must not be blank.")
        return cleaned

    @field_validator("target_url")
    @classmethod
    def validate_target_url(cls, value: str) -> str:
        return _validate_http_url(value)

    @field_validator("expected_schema")
    @classmethod
    def validate_expected_schema(cls, value: dict[str, Any]) -> dict[str, Any]:
        validate_schema_definition(value)
        return value


class EndpointUpdate(BaseModel):
    """Partial update payload for endpoint config (never rotates signing_secret)."""

    name: str | None = Field(default=None, min_length=1, max_length=255)
    target_url: str | None = Field(default=None, min_length=1, max_length=2048)
    expected_schema: dict[str, Any] | None = None
    rate_limit_rps: int | None = Field(default=None, gt=0, le=10_000)
    drift_mode: DriftMode | None = None
    idempotency_ttl_seconds: int | None = Field(default=None, gt=0, le=604_800)
    is_active: bool | None = None

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("name must not be blank.")
        return cleaned

    @field_validator("target_url")
    @classmethod
    def validate_target_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return _validate_http_url(value)

    @field_validator("expected_schema")
    @classmethod
    def validate_expected_schema(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        if value is not None:
            validate_schema_definition(value)
        return value


class EndpointResponse(BaseModel):
    """Public endpoint metadata (never exposes signing_secret)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    target_url: str
    expected_schema: dict[str, Any]
    rate_limit_rps: int
    drift_mode: DriftMode
    idempotency_ttl_seconds: int
    is_active: bool
    created_at: datetime


class EndpointCreatedResponse(EndpointResponse):
    """Returned once on endpoint creation; includes the signing_secret."""

    signing_secret: str
