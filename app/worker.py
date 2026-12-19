import asyncio
import logging
import signal
from datetime import timedelta

import httpx
import redis.asyncio as aioredis
from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.exc import SQLAlchemyError

from app.core.config import Settings, get_settings
from app.db.database import AsyncSessionLocal, engine
from app.db.models import DeliveryAttempt, Endpoint, Event, EventStatus, utc_now
from app.services.delivery import DeliveryOutcome, DeliverySnapshot, deliver_event
from app.services.rate_limit import check_endpoint_rate_limit

logger = logging.getLogger("hookguard.worker")

_CLAIMABLE_STATUSES = (EventStatus.PENDING, EventStatus.RETRYING)


async def claim_due_events(settings: Settings) -> list[DeliverySnapshot]:
    """Claim a batch of due events using FOR UPDATE SKIP LOCKED and release locks immediately."""
    now = utc_now()
    stale_before = now - timedelta(seconds=settings.worker_lease_timeout_seconds)

    async with AsyncSessionLocal() as session:
        stmt = (
            select(Event, Endpoint)
            .join(Endpoint, Endpoint.id == Event.endpoint_id)
            .where(
                Endpoint.is_active.is_(True),
                Event.status.in_(_CLAIMABLE_STATUSES),
                or_(Event.next_retry_at.is_(None), Event.next_retry_at <= now),
                or_(Event.locked_at.is_(None), Event.locked_at <= stale_before),
            )
            .order_by(Event.next_retry_at.asc().nulls_first(), Event.created_at.asc())
            .limit(settings.worker_batch_size)
            .with_for_update(of=Event, skip_locked=True)
        )
        rows = (await session.execute(stmt)).all()
        if not rows:
            return []

        event_ids = [event.id for event, _ in rows]
        max_attempt_rows = (
            await session.execute(
                select(
                    DeliveryAttempt.event_id,
                    func.coalesce(func.max(DeliveryAttempt.attempt_number), 0),
                )
                .where(DeliveryAttempt.event_id.in_(event_ids))
                .group_by(DeliveryAttempt.event_id)
            )
        ).all()
        max_attempts_by_event = {event_id: max_num for event_id, max_num in max_attempt_rows}

        snapshots: list[DeliverySnapshot] = []
        for event, endpoint in rows:
            event.locked_at = now
            payload = event.patched_payload if event.patched_payload is not None else event.raw_payload
            snapshots.append(
                DeliverySnapshot(
                    event_id=event.id,
                    endpoint_id=endpoint.id,
                    target_url=endpoint.target_url,
                    signing_secret=endpoint.signing_secret,
                    rate_limit_rps=endpoint.rate_limit_rps,
                    external_event_id=event.external_event_id,
                    payload=payload,
                    attempt_count=event.attempt_count,
                    next_attempt_number=max_attempts_by_event.get(event.id, 0) + 1,
                    claimed_locked_at=now,
                )
            )

        await session.commit()
        return snapshots


async def _defer_event(snapshot: DeliverySnapshot, delay_seconds: float) -> None:
    """Release lease and defer event without incrementing attempt_count (fenced UPDATE)."""
    next_time = utc_now() + timedelta(seconds=delay_seconds)
    async with AsyncSessionLocal() as session:
        stmt = (
            update(Event)
            .where(
                and_(
                    Event.id == snapshot.event_id,
                    Event.status.in_(_CLAIMABLE_STATUSES),
                    Event.locked_at == snapshot.claimed_locked_at,
                )
            )
            .values(locked_at=None, next_retry_at=next_time, updated_at=utc_now())
            .returning(Event.id)
        )
        updated_id = (await session.execute(stmt)).scalar_one_or_none()
        if updated_id is None:
            logger.warning("Skipped stale rate-limit defer for event %s.", snapshot.event_id)
            return
        await session.commit()


async def _record_outcome(snapshot: DeliverySnapshot, outcome: DeliveryOutcome) -> None:
    """Persist delivery outcome with lease fencing and monotonic attempt_number."""
    now = utc_now()
    async with AsyncSessionLocal() as session:
        fence_stmt = (
            update(Event)
            .where(
                and_(
                    Event.id == snapshot.event_id,
                    Event.status.in_(_CLAIMABLE_STATUSES),
                    Event.locked_at == snapshot.claimed_locked_at,
                )
            )
            .values(
                status=outcome.new_status,
                attempt_count=outcome.new_attempt_count,
                last_error=outcome.error_message,
                next_retry_at=outcome.next_retry_at,
                locked_at=None,
                updated_at=now,
            )
            .returning(Event.id)
        )
        updated_id = (await session.execute(fence_stmt)).scalar_one_or_none()
        if updated_id is None:
            logger.warning("Skipped stale delivery outcome for event %s.", snapshot.event_id)
            return

        next_attempt_number = (
            await session.execute(
                select(func.coalesce(func.max(DeliveryAttempt.attempt_number), 0) + 1).where(
                    DeliveryAttempt.event_id == snapshot.event_id
                )
            )
        ).scalar_one()

        session.add(
            DeliveryAttempt(
                event_id=snapshot.event_id,
                attempt_number=int(next_attempt_number),
                status_code=outcome.status_code,
                latency_ms=outcome.latency_ms,
                response_body_snippet=outcome.response_body_snippet,
                error_message=outcome.error_message,
            )
        )
        await session.commit()


async def _process_snapshot(
    snapshot: DeliverySnapshot,
    semaphore: asyncio.Semaphore,
    redis_client: aioredis.Redis,
    http_client: httpx.AsyncClient,
    settings: Settings,
) -> None:
    async with semaphore:
        allowed, defer_seconds = await check_endpoint_rate_limit(
            redis_client=redis_client,
            endpoint_id=snapshot.endpoint_id,
            rate_limit_rps=snapshot.rate_limit_rps,
        )
        if not allowed:
            await _defer_event(snapshot, defer_seconds)
            logger.debug("Deferred event %s by %.2fs due to rate limit.", snapshot.event_id, defer_seconds)
            return

        outcome = await deliver_event(http_client, snapshot, settings)
        await _record_outcome(snapshot, outcome)
        logger.info(
            "Event %s -> %s (cycle_attempt=%d, http=%s, latency_ms=%s)",
            snapshot.event_id,
            outcome.new_status.value,
            outcome.new_attempt_count,
            outcome.status_code,
            outcome.latency_ms,
        )


def _install_signal_handlers(shutdown_event: asyncio.Event) -> None:
    loop = asyncio.get_running_loop()

    def _trigger_shutdown(signum: int, _frame: object) -> None:
        logger.info("Received signal %s; shutting down gracefully...", signum)
        loop.call_soon_threadsafe(shutdown_event.set)

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            signal.signal(sig, _trigger_shutdown)
        except (OSError, ValueError):
            continue


async def run_worker() -> None:
    """Run the standalone async delivery worker loop until signaled to stop."""
    settings = get_settings()
    logging.basicConfig(
        level=settings.log_level,
        format="%(asctime)s %(levelname)s %(name)s - %(message)s",
    )

    shutdown_event = asyncio.Event()
    _install_signal_handlers(shutdown_event)

    redis_client = aioredis.from_url(
        settings.redis_url.get_secret_value(),
        decode_responses=True,
        socket_connect_timeout=settings.healthcheck_timeout_seconds,
        socket_timeout=settings.healthcheck_timeout_seconds,
    )
    timeout = httpx.Timeout(
        settings.delivery_timeout_seconds,
        connect=min(5.0, settings.delivery_timeout_seconds),
    )
    http_client = httpx.AsyncClient(follow_redirects=False, timeout=timeout)
    semaphore = asyncio.Semaphore(settings.worker_concurrency)

    logger.info(
        "HookGuard worker started (batch=%d, concurrency=%d, poll=%.2fs, allow_local=%s).",
        settings.worker_batch_size,
        settings.worker_concurrency,
        settings.worker_poll_interval_seconds,
        settings.allow_local_target_urls,
    )

    try:
        while not shutdown_event.is_set():
            try:
                batch = await claim_due_events(settings)
            except (SQLAlchemyError, OSError) as exc:
                logger.warning("Claim query failed (%s); retrying after poll interval.", type(exc).__name__)
                batch = []

            if not batch:
                try:
                    await asyncio.wait_for(
                        shutdown_event.wait(),
                        timeout=settings.worker_poll_interval_seconds,
                    )
                except TimeoutError:
                    pass
                continue

            results = await asyncio.gather(
                *(
                    _process_snapshot(snap, semaphore, redis_client, http_client, settings)
                    for snap in batch
                ),
                return_exceptions=True,
            )
            for snap, result in zip(batch, results, strict=True):
                if isinstance(result, Exception):
                    logger.warning(
                        "Unhandled error processing event %s: %s",
                        snap.event_id,
                        type(result).__name__,
                    )
    finally:
        await http_client.aclose()
        await redis_client.aclose()
        await engine.dispose()
        logger.info("HookGuard worker stopped cleanly.")


if __name__ == "__main__":
    asyncio.run(run_worker())
