import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_admin_api_key
from app.db.database import get_db
from app.db.models import Endpoint, Event, EventStatus, SchemaPatch, SchemaPatchStatus, utc_now
from app.schemas.schema_patches import (
    SchemaPatchApproveRequest,
    SchemaPatchApproveResponse,
    SchemaPatchDetailResponse,
    SchemaPatchListResponse,
    SchemaPatchPreviewRequest,
    SchemaPatchPreviewResponse,
    SchemaPatchSummaryResponse,
)
from app.services.patching import (
    build_field_mapping_summary,
    evaluate_patch_on_payload,
    order_operations,
)

router = APIRouter(
    prefix="/api/schema-patches",
    tags=["schema-patches"],
    dependencies=[Depends(require_admin_api_key)],
)


def _to_summary(patch: SchemaPatch, quarantined_count: int) -> SchemaPatchSummaryResponse:
    return SchemaPatchSummaryResponse(
        id=patch.id,
        endpoint_id=patch.endpoint_id,
        schema_fingerprint=patch.schema_fingerprint,
        status=patch.status,
        approved=patch.approved,
        is_safe_auto_apply=patch.is_safe_auto_apply,
        quarantined_event_count=quarantined_count,
        created_at=patch.created_at,
        updated_at=patch.updated_at,
    )


def _to_detail(patch: SchemaPatch, quarantined_count: int) -> SchemaPatchDetailResponse:
    return SchemaPatchDetailResponse(
        **_to_summary(patch, quarantined_count).model_dump(),
        field_mapping=patch.field_mapping,
        drift_report=patch.drift_report,
        operations=patch.operations,
    )


@router.get("", response_model=SchemaPatchListResponse)
async def list_schema_patches(
    endpoint_id: uuid.UUID | None = None,
    patch_status: SchemaPatchStatus | None = Query(default=None, alias="status"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
) -> SchemaPatchListResponse:
    """List schema patches with grouped quarantined_event_count (no N+1 queries)."""
    filters = []
    if endpoint_id is not None:
        filters.append(SchemaPatch.endpoint_id == endpoint_id)
    if patch_status is not None:
        filters.append(SchemaPatch.status == patch_status)

    total = int((await db.execute(select(func.count(SchemaPatch.id)).where(*filters))).scalar_one())

    items_stmt = (
        select(SchemaPatch)
        .where(*filters)
        .order_by(SchemaPatch.created_at.desc())
        .limit(limit)
        .offset(offset)
    )
    patches = (await db.execute(items_stmt)).scalars().all()

    counts_by_patch: dict[uuid.UUID, int] = {}
    if patches:
        patch_ids = [p.id for p in patches]
        count_rows = (
            await db.execute(
                select(Event.schema_patch_id, func.count(Event.id))
                .where(
                    Event.schema_patch_id.in_(patch_ids),
                    Event.status == EventStatus.QUARANTINED,
                )
                .group_by(Event.schema_patch_id)
            )
        ).all()
        counts_by_patch = {pid: int(cnt) for pid, cnt in count_rows if pid is not None}

    return SchemaPatchListResponse(
        items=[_to_summary(p, counts_by_patch.get(p.id, 0)) for p in patches],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/{patch_id}", response_model=SchemaPatchDetailResponse)
async def get_schema_patch(
    patch_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
) -> SchemaPatchDetailResponse:
    """Fetch full details for one schema patch."""
    patch = await db.get(SchemaPatch, patch_id)
    if patch is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Schema patch not found.",
        )

    quarantined_count = int(
        (
            await db.execute(
                select(func.count(Event.id)).where(
                    Event.schema_patch_id == patch.id,
                    Event.status == EventStatus.QUARANTINED,
                )
            )
        ).scalar_one()
    )
    return _to_detail(patch, quarantined_count)


@router.post("/{patch_id}/preview", response_model=SchemaPatchPreviewResponse)
async def preview_schema_patch(
    patch_id: uuid.UUID,
    body: SchemaPatchPreviewRequest,
    db: AsyncSession = Depends(get_db),
) -> SchemaPatchPreviewResponse:
    """Preview patch transformation in memory without mutating database state."""
    patch = await db.get(SchemaPatch, patch_id)
    if patch is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Schema patch not found.",
        )

    endpoint = await db.get(Endpoint, patch.endpoint_id)
    if endpoint is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Endpoint not found.",
        )

    if body.event_id is not None:
        event = await db.get(Event, body.event_id)
        if event is None or event.endpoint_id != patch.endpoint_id:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Event not found for this patch's endpoint.",
            )
    else:
        stmt = (
            select(Event)
            .where(
                Event.endpoint_id == patch.endpoint_id,
                Event.schema_patch_id == patch.id,
                Event.status == EventStatus.QUARANTINED,
            )
            .order_by(Event.created_at.desc())
            .limit(1)
        )
        event = (await db.execute(stmt)).scalar_one_or_none()
        if event is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="No quarantined event found to preview for this patch.",
            )

    raw_ops = (
        [op.model_dump() for op in body.operations]
        if body.operations is not None
        else patch.operations
    )
    ops = order_operations(raw_ops)
    patched_payload, valid, apply_errors, validation_errors = evaluate_patch_on_payload(
        event.raw_payload,
        ops,
        endpoint.expected_schema,
    )
    return SchemaPatchPreviewResponse(
        event_id=event.id,
        operations=ops,
        raw_payload=event.raw_payload,
        patched_payload=patched_payload,
        valid=valid,
        apply_errors=apply_errors,
        validation_errors=validation_errors,
    )


@router.post("/{patch_id}/approve", response_model=SchemaPatchApproveResponse)
async def approve_schema_patch(
    patch_id: uuid.UUID,
    body: SchemaPatchApproveRequest,
    db: AsyncSession = Depends(get_db),
) -> SchemaPatchApproveResponse:
    """Approve a PENDING_REVIEW patch and optionally apply it to quarantined events."""
    patch = (
        await db.execute(
            select(SchemaPatch).where(SchemaPatch.id == patch_id).with_for_update()
        )
    ).scalar_one_or_none()
    if patch is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Schema patch not found.",
        )

    if patch.status != SchemaPatchStatus.PENDING_REVIEW:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot approve patch in status '{patch.status.value}'.",
        )

    endpoint = await db.get(Endpoint, patch.endpoint_id)
    if endpoint is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Endpoint not found.",
        )

    raw_ops = (
        [op.model_dump() for op in body.operations]
        if body.operations is not None
        else patch.operations
    )
    ops = order_operations(raw_ops)
    now = utc_now()

    patch.operations = ops
    patch.field_mapping = build_field_mapping_summary(ops)
    patch.status = SchemaPatchStatus.APPROVED
    patch.approved = True
    patch.updated_at = now

    applied_count = 0
    failed_count = 0
    failed_event_ids: list[uuid.UUID] = []

    if body.apply_quarantined:
        events_stmt = (
            select(Event)
            .where(
                Event.endpoint_id == patch.endpoint_id,
                Event.schema_patch_id == patch.id,
                Event.status == EventStatus.QUARANTINED,
            )
            .with_for_update()
        )
        quarantined_events = (await db.execute(events_stmt)).scalars().all()
        for event in quarantined_events:
            patched_payload, valid, apply_errors, validation_errors = evaluate_patch_on_payload(
                event.raw_payload,
                ops,
                endpoint.expected_schema,
            )
            if valid:
                event.patched_payload = patched_payload
                event.status = EventStatus.PENDING
                event.attempt_count = 0
                event.last_error = None
                event.next_retry_at = now
                event.locked_at = None
                event.updated_at = now
                applied_count += 1
            else:
                reason = (
                    "; ".join(apply_errors)
                    if apply_errors
                    else f"{len(validation_errors)} schema validation error(s) remain after patching."
                )
                event.last_error = f"Patch failed validation: {reason}"
                event.updated_at = now
                failed_count += 1
                failed_event_ids.append(event.id)

    await db.commit()

    remaining_quarantined = int(
        (
            await db.execute(
                select(func.count(Event.id)).where(
                    Event.schema_patch_id == patch.id,
                    Event.status == EventStatus.QUARANTINED,
                )
            )
        ).scalar_one()
    )
    return SchemaPatchApproveResponse(
        patch=_to_detail(patch, remaining_quarantined),
        applied_count=applied_count,
        failed_count=failed_count,
        failed_event_ids=failed_event_ids,
    )


@router.post("/{patch_id}/reject", response_model=SchemaPatchDetailResponse)
async def reject_schema_patch(
    patch_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
) -> SchemaPatchDetailResponse:
    """Reject a PENDING_REVIEW patch; halts future auto-applies for this fingerprint."""
    patch = (
        await db.execute(
            select(SchemaPatch).where(SchemaPatch.id == patch_id).with_for_update()
        )
    ).scalar_one_or_none()
    if patch is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Schema patch not found.",
        )

    if patch.status != SchemaPatchStatus.PENDING_REVIEW:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Cannot reject patch in status '{patch.status.value}'.",
        )

    patch.status = SchemaPatchStatus.REJECTED
    patch.approved = False
    patch.updated_at = utc_now()
    await db.commit()

    quarantined_count = int(
        (
            await db.execute(
                select(func.count(Event.id)).where(
                    Event.schema_patch_id == patch.id,
                    Event.status == EventStatus.QUARANTINED,
                )
            )
        ).scalar_one()
    )
    return _to_detail(patch, quarantined_count)
