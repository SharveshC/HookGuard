from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_admin_api_key
from app.db.database import get_db
from app.db.models import Endpoint, Event, EventStatus, SchemaPatch, SchemaPatchStatus

router = APIRouter(
    prefix="/api/stats",
    tags=["stats"],
    dependencies=[Depends(require_admin_api_key)],
)


class StatsResponse(BaseModel):
    """Aggregate read-only operational counts for the dashboard overview."""

    events_by_status: dict[str, int]
    total_events: int
    pending_review_patches: int
    active_endpoints: int
    total_endpoints: int


@router.get("", response_model=StatsResponse)
async def get_stats(db: AsyncSession = Depends(get_db)) -> StatsResponse:
    """Return event, patch, and endpoint counts initialized for every EventStatus."""
    events_by_status = {status_member.value: 0 for status_member in EventStatus}

    status_rows = (
        await db.execute(select(Event.status, func.count(Event.id)).group_by(Event.status))
    ).all()
    for ev_status, count in status_rows:
        key = ev_status.value if isinstance(ev_status, EventStatus) else str(ev_status)
        events_by_status[key] = int(count)

    pending_review_patches = int(
        (
            await db.execute(
                select(func.count(SchemaPatch.id)).where(
                    SchemaPatch.status == SchemaPatchStatus.PENDING_REVIEW
                )
            )
        ).scalar_one()
    )

    total_endpoints = int((await db.execute(select(func.count(Endpoint.id)))).scalar_one())
    active_endpoints = int(
        (
            await db.execute(select(func.count(Endpoint.id)).where(Endpoint.is_active.is_(True)))
        ).scalar_one()
    )

    return StatsResponse(
        events_by_status=events_by_status,
        total_events=sum(events_by_status.values()),
        pending_review_patches=pending_review_patches,
        active_endpoints=active_endpoints,
        total_endpoints=total_endpoints,
    )
