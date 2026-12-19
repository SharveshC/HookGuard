import enum
import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Enum as SQLEnum,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.database import Base


def utc_now() -> datetime:
    """Return a timezone-aware UTC timestamp."""
    return datetime.now(timezone.utc)


class DriftMode(str, enum.Enum):
    AUTO_APPLY = "AUTO_APPLY"
    QUARANTINE = "QUARANTINE"


class EventStatus(str, enum.Enum):
    PENDING = "PENDING"
    DELIVERED = "DELIVERED"
    RETRYING = "RETRYING"
    DLQ = "DLQ"
    DRIFT_DETECTED = "DRIFT_DETECTED"
    QUARANTINED = "QUARANTINED"


class Endpoint(Base):
    """Registered downstream webhook destination and schema contract."""

    __tablename__ = "endpoints"
    __table_args__ = (
        CheckConstraint("rate_limit_rps > 0", name="ck_endpoints_rate_limit_positive"),
        CheckConstraint(
            "idempotency_ttl_seconds > 0",
            name="ck_endpoints_idempotency_ttl_positive",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    target_url: Mapped[str] = mapped_column(String(2048), nullable=False)
    signing_secret: Mapped[str] = mapped_column(String(255), nullable=False)
    expected_schema: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    rate_limit_rps: Mapped[int] = mapped_column(Integer, nullable=False, default=10)
    idempotency_ttl_seconds: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=86_400,
        server_default="86400",
    )
    drift_mode: Mapped[DriftMode] = mapped_column(
        SQLEnum(
            DriftMode,
            name="drift_mode",
            native_enum=False,
            validate_strings=True,
            create_constraint=True,
            length=32,
        ),
        nullable=False,
        default=DriftMode.QUARANTINE,
    )
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
        server_default=func.now(),
    )

    events: Mapped[list["Event"]] = relationship(
        back_populates="endpoint",
        cascade="all, delete-orphan",
    )
    schema_patches: Mapped[list["SchemaPatch"]] = relationship(
        back_populates="endpoint",
        cascade="all, delete-orphan",
    )


class Event(Base):
    """Inbound webhook event tracked through validation, patching, and delivery."""

    __tablename__ = "events"
    __table_args__ = (
        UniqueConstraint("endpoint_id", "external_event_id", name="uq_events_endpoint_external_id"),
        CheckConstraint("attempt_count >= 0", name="ck_events_attempt_count_non_negative"),
        Index(
            "ix_events_poll_due",
            "status",
            "next_retry_at",
            postgresql_where=text("status IN ('PENDING', 'RETRYING')"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    endpoint_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("endpoints.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    external_event_id: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    raw_headers: Mapped[dict[str, str]] = mapped_column(
        JSON,
        nullable=False,
        default=dict,
        server_default="{}",
    )
    raw_payload: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    patched_payload: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    status: Mapped[EventStatus] = mapped_column(
        SQLEnum(
            EventStatus,
            name="event_status",
            native_enum=False,
            validate_strings=True,
            create_constraint=True,
            length=32,
        ),
        nullable=False,
        default=EventStatus.PENDING,
        index=True,
    )
    attempt_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    next_retry_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
        default=utc_now,
        server_default=func.now(),
    )
    locked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
        onupdate=utc_now,
        server_default=func.now(),
    )

    endpoint: Mapped["Endpoint"] = relationship(back_populates="events")
    delivery_attempts: Mapped[list["DeliveryAttempt"]] = relationship(
        back_populates="event",
        cascade="all, delete-orphan",
    )


class DeliveryAttempt(Base):
    """Immutable audit record of each outbound webhook delivery attempt."""

    __tablename__ = "delivery_attempts"
    __table_args__ = (
        CheckConstraint("attempt_number >= 1", name="ck_delivery_attempts_number_positive"),
        CheckConstraint(
            "latency_ms IS NULL OR latency_ms >= 0",
            name="ck_delivery_attempts_latency_non_negative",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    event_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("events.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    attempt_number: Mapped[int] = mapped_column(Integer, nullable=False)
    status_code: Mapped[int | None] = mapped_column(Integer, nullable=True)
    latency_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    response_body_snippet: Mapped[str | None] = mapped_column(Text, nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
        server_default=func.now(),
    )

    event: Mapped["Event"] = relationship(back_populates="delivery_attempts")


class SchemaPatch(Base):
    """Stored field-mapping patch generated for a drifted payload fingerprint."""

    __tablename__ = "schema_patches"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    endpoint_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True),
        ForeignKey("endpoints.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    schema_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    field_mapping: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    approved: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utc_now,
        server_default=func.now(),
    )

    endpoint: Mapped["Endpoint"] = relationship(back_populates="schema_patches")
