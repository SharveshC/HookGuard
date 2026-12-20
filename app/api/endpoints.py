import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_admin_api_key
from app.core.config import Settings, get_settings
from app.db.database import get_db
from app.db.models import Endpoint
from app.schemas.endpoints import (
    EndpointCreate,
    EndpointCreatedResponse,
    EndpointResponse,
    EndpointUpdate,
)
from app.services.security import generate_signing_secret
from app.services.ssrf import SSRFBlockedError, validate_target_url

router = APIRouter(
    prefix="/api/endpoints",
    tags=["endpoints"],
    dependencies=[Depends(require_admin_api_key)],
)


@router.post(
    "",
    response_model=EndpointCreatedResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_endpoint(
    body: EndpointCreate,
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> EndpointCreatedResponse:
    """Register a webhook endpoint and return its signing_secret once."""
    try:
        validated_url = await validate_target_url(
            body.target_url,
            allow_local=settings.allow_local_target_urls,
        )
    except SSRFBlockedError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid target_url: {exc}",
        ) from exc

    signing_secret = body.signing_secret or generate_signing_secret()
    ttl_seconds = (
        body.idempotency_ttl_seconds
        if body.idempotency_ttl_seconds is not None
        else settings.default_idempotency_ttl_seconds
    )

    endpoint = Endpoint(
        name=body.name,
        target_url=validated_url,
        signing_secret=signing_secret,
        expected_schema=body.expected_schema,
        rate_limit_rps=body.rate_limit_rps,
        drift_mode=body.drift_mode,
        idempotency_ttl_seconds=ttl_seconds,
    )
    db.add(endpoint)
    await db.commit()
    await db.refresh(endpoint)
    return EndpointCreatedResponse.model_validate(endpoint)


@router.get("", response_model=list[EndpointResponse])
async def list_endpoints(
    db: AsyncSession = Depends(get_db),
) -> list[EndpointResponse]:
    """List registered endpoints without exposing signing secrets."""
    result = await db.execute(select(Endpoint).order_by(Endpoint.created_at.desc()))
    endpoints = result.scalars().all()
    return [EndpointResponse.model_validate(ep) for ep in endpoints]


@router.get("/{endpoint_id}", response_model=EndpointResponse)
async def get_endpoint(
    endpoint_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
) -> EndpointResponse:
    """Fetch endpoint metadata without exposing its signing secret."""
    endpoint = await db.get(Endpoint, endpoint_id)
    if endpoint is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Endpoint not found.",
        )
    return EndpointResponse.model_validate(endpoint)


@router.patch("/{endpoint_id}", response_model=EndpointResponse)
async def update_endpoint(
    endpoint_id: uuid.UUID,
    body: EndpointUpdate,
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> EndpointResponse:
    """Update endpoint settings without rotating or exposing signing_secret."""
    endpoint = await db.get(Endpoint, endpoint_id)
    if endpoint is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Endpoint not found.",
        )

    updates = body.model_dump(exclude_unset=True)
    for field_name, value in updates.items():
        if value is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Field '{field_name}' cannot be null.",
            )

    if "target_url" in updates:
        try:
            updates["target_url"] = await validate_target_url(
                updates["target_url"],
                allow_local=settings.allow_local_target_urls,
            )
        except SSRFBlockedError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid target_url: {exc}",
            ) from exc

    for field_name, value in updates.items():
        setattr(endpoint, field_name, value)

    await db.commit()
    await db.refresh(endpoint)
    return EndpointResponse.model_validate(endpoint)
