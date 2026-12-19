import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.db.models import SchemaPatchStatus
from app.services.patching import split_dot_path


class RenameOperation(BaseModel):
    op: Literal["rename"]
    source_path: str = Field(min_length=1, max_length=255)
    target_path: str = Field(min_length=1, max_length=255)

    @field_validator("source_path", "target_path")
    @classmethod
    def validate_path(cls, value: str) -> str:
        split_dot_path(value)
        return value


class CoerceTypeOperation(BaseModel):
    op: Literal["coerce_type"]
    path: str = Field(min_length=1, max_length=255)
    target_type: Literal["integer", "number", "boolean", "string"]

    @field_validator("path")
    @classmethod
    def validate_path(cls, value: str) -> str:
        split_dot_path(value)
        return value


class SetDefaultOperation(BaseModel):
    op: Literal["set_default"]
    path: str = Field(min_length=1, max_length=255)
    value: Any

    @field_validator("path")
    @classmethod
    def validate_path(cls, value: str) -> str:
        split_dot_path(value)
        return value


class RemoveFieldOperation(BaseModel):
    op: Literal["remove_field"]
    path: str = Field(min_length=1, max_length=255)

    @field_validator("path")
    @classmethod
    def validate_path(cls, value: str) -> str:
        split_dot_path(value)
        return value


PatchOperation = Annotated[
    RenameOperation | CoerceTypeOperation | SetDefaultOperation | RemoveFieldOperation,
    Field(discriminator="op"),
]


class SchemaPatchSummaryResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    endpoint_id: uuid.UUID
    schema_fingerprint: str
    status: SchemaPatchStatus
    approved: bool
    is_safe_auto_apply: bool
    quarantined_event_count: int = 0
    created_at: datetime
    updated_at: datetime


class SchemaPatchDetailResponse(SchemaPatchSummaryResponse):
    field_mapping: dict[str, Any]
    drift_report: list[dict[str, Any]]
    operations: list[dict[str, Any]]


class SchemaPatchListResponse(BaseModel):
    items: list[SchemaPatchSummaryResponse]
    total: int
    limit: int
    offset: int


class SchemaPatchApproveRequest(BaseModel):
    operations: list[PatchOperation] | None = None
    apply_quarantined: bool = True


class SchemaPatchApproveResponse(BaseModel):
    patch: SchemaPatchDetailResponse
    applied_count: int
    failed_count: int
    failed_event_ids: list[uuid.UUID]


class SchemaPatchPreviewRequest(BaseModel):
    event_id: uuid.UUID | None = None
    operations: list[PatchOperation] | None = None


class SchemaPatchPreviewResponse(BaseModel):
    event_id: uuid.UUID
    operations: list[dict[str, Any]]
    raw_payload: dict[str, Any]
    patched_payload: dict[str, Any]
    valid: bool
    apply_errors: list[str]
    validation_errors: list[dict[str, Any]]
