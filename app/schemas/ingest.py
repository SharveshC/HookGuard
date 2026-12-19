import uuid
from typing import Literal

from pydantic import BaseModel


class IngestResponse(BaseModel):
    """Response returned immediately by the ingestion gateway."""

    event_id: uuid.UUID | None = None
    status: Literal["accepted", "duplicate", "quarantined"]
    idempotency_key: str
    patch_id: uuid.UUID | None = None
