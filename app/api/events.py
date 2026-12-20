import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_admin_api_key
from app.db.database import get_db
from app.db.models import (
    DeliveryAttempt,
    Endpoint,
    Event,
    EventStatus,
    SchemaPatch,
    SchemaPatchStatus,
    utc_now,
)
from app.schemas.events import (
    DeliveryAttemptResponse,
    EventDetailResponse,
    EventListResponse,
    EventSummaryResponse,
    ReplayResponse,
)
from app.services.patching import evaluate_patch_on_payload
from app.services.schema_drift import detect_schema_drift

router = APIRouter(
    prefix="/api/events",
    tags=["events"],
    dependencies=[Depends(require_admin_api_key)],
)

_REPLAYABLE_STATUSES = frozenset({EventStatus.DLQ, EventStatus.QUARANTINED})


@router.get("", response_model=EventListResponse)
async def list_events(
    endpoint_id: uuid.UUID | None = None,
    event_status: EventStatus | None = Query(default=None, alias="status"),
    schema_patch_id: uuid.UUID | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
) -> EventListResponse:
    """List webhook events with optional filtering and pagination (newest first)."""
    filters = []
    if endpoint_id is not None:
        filters.append(Event.endpoint_id == endpoint_id)
    if event_status is not None:
        filters.append(Event.status == event_status)
    if schema_patch_id is not None:
        filters.append(Event.schema_patch_id == schema_patch_id)

    count_stmt = select(func.count(Event.id)).where(*filters)
    total = int((await db.execute(count_stmt)).scalar_one())

    items_stmt = (
        select(Event)
        .where(*filters)
        .order_by(Event.created_at.desc())
        .limit(limit)
        .offset(offset)
    )
    events = (await db.execute(items_stmt)).scalars().all()
    return EventListResponse(
        items=[EventSummaryResponse.model_validate(ev) for ev in events],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/{event_id}", response_model=EventDetailResponse)
async def get_event(
    event_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
) -> EventDetailResponse:
    """Fetch full event details and ordered delivery attempts."""
    event = await db.get(Event, event_id)
    if event is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Event not found.",
        )

    attempts_stmt = (
        select(DeliveryAttempt)
        .where(DeliveryAttempt.event_id == event_id)
        .order_by(DeliveryAttempt.attempt_number.asc(), DeliveryAttempt.created_at.asc())
    )
    attempts = (await db.execute(attempts_stmt)).scalars().all()

    summary = EventSummaryResponse.model_validate(event)
    return EventDetailResponse(
        **summary.model_dump(),
        raw_headers=event.raw_headers,
        raw_payload=event.raw_payload,
        patched_payload=event.patched_payload,
        drift_report=event.drift_report,
        delivery_attempts=[DeliveryAttemptResponse.model_validate(a) for a in attempts],
    )


@router.post(
    "/{event_id}/replay",
    response_model=ReplayResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def replay_event(
    event_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
) -> ReplayResponse:
    """Reset a DLQ or QUARANTINED event for delivery with a fresh retry budget.

    Uses SELECT ... FOR UPDATE to prevent concurrent replay race conditions.
    Delivery attempt history remains monotonic across replays.
    """
    stmt = select(Event).where(Event.id == event_id).with_for_update()
    event = (await db.execute(stmt)).scalar_one_or_none()
    if event is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Event not found.",
        )

    if event.status not in _REPLAYABLE_STATUSES:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot replay event in status '{event.status.value}'.",
        )

    if event.status == EventStatus.QUARANTINED:
        endpoint = await db.get(Endpoint, event.endpoint_id)
        if endpoint is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Endpoint not found.",
            )

        existing_patched_valid = (
            event.patched_payload is not None
            and not detect_schema_drift(event.patched_payload, endpoint.expected_schema)
        )
        if not existing_patched_valid:
            patch = (
                await db.get(SchemaPatch, event.schema_patch_id)
                if event.schema_patch_id is not None
                else None
            )
            if patch is None or patch.status != SchemaPatchStatus.APPROVED:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Cannot replay QUARANTINED event until a schema patch is approved.",
                )
            patched_payload, valid, apply_errors, validation_errors = evaluate_patch_on_payload(
                event.raw_payload,
                patch.operations,
                endpoint.expected_schema,
            )
            if not valid:
                reason = (
                    "; ".join(apply_errors)
                    if apply_errors
                    else f"{len(validation_errors)} schema error(s) remain after patching."
                )
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"Approved patch does not satisfy current expected_schema: {reason}",
                )
            event.patched_payload = patched_payload

    now = utc_now()
    event.status = EventStatus.PENDING
    event.attempt_count = 0
    event.last_error = None
    event.next_retry_at = now
    event.locked_at = None
    event.updated_at = now

    await db.commit()
    return ReplayResponse(
        event=EventSummaryResponse.model_validate(event),
        message="Event re-queued for delivery.",
    )
