import uuid
from typing import Literal

from pydantic import BaseModel


class IngestResponse(BaseModel):
    """Response returned immediately by the ingestion gateway."""

    event_id: uuid.UUID | None = None
    status: Literal["accepted", "duplicate"]
    idempotency_key: str
