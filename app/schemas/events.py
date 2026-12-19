import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict

from app.db.models import EventStatus


class DeliveryAttemptResponse(BaseModel):
    """Audit record for a single outbound delivery attempt."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    attempt_number: int
    status_code: int | None
    latency_ms: int | None
    response_body_snippet: str | None
    error_message: str | None
    created_at: datetime


class EventSummaryResponse(BaseModel):
    """Summary metadata for an event (never exposes endpoint signing_secret)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    endpoint_id: uuid.UUID
    external_event_id: str
    status: EventStatus
    attempt_count: int
    last_error: str | None
    schema_patch_id: uuid.UUID | None = None
    next_retry_at: datetime | None
    created_at: datetime
    updated_at: datetime


class EventDetailResponse(EventSummaryResponse):
    """Full event inspection payload including ordered delivery attempts."""

    raw_headers: dict[str, str]
    raw_payload: dict[str, Any]
    patched_payload: dict[str, Any] | None
    drift_report: list[dict[str, Any]] | None = None
    delivery_attempts: list[DeliveryAttemptResponse]


class EventListResponse(BaseModel):
    """Paginated list of webhook events."""

    items: list[EventSummaryResponse]
    total: int
    limit: int
    offset: int


class ReplayResponse(BaseModel):
    """Result of manually re-enqueueing a DLQ or QUARANTINED event."""

    event: EventSummaryResponse
    message: str
