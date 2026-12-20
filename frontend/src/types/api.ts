export type DriftMode = "AUTO_APPLY" | "QUARANTINE";

export type EventStatus =
  | "PENDING"
  | "DELIVERED"
  | "RETRYING"
  | "DLQ"
  | "DRIFT_DETECTED"
  | "QUARANTINED";

export type SchemaPatchStatus = "PENDING_REVIEW" | "APPROVED" | "REJECTED";

export interface HealthResponse {
  status: "ok" | "degraded";
  postgres: boolean;
  redis: boolean;
}

export interface StatsResponse {
  events_by_status: Record<EventStatus, number>;
  total_events: number;
  pending_review_patches: number;
  active_endpoints: number;
  total_endpoints: number;
}

export interface EndpointResponse {
  id: string;
  name: string;
  target_url: string;
  expected_schema: Record<string, unknown>;
  rate_limit_rps: number;
  drift_mode: DriftMode;
  idempotency_ttl_seconds: number;
  is_active: boolean;
  created_at: string;
}

export interface EndpointCreatedResponse extends EndpointResponse {
  signing_secret: string;
}

export interface EndpointCreate {
  name: string;
  target_url: string;
  signing_secret?: string;
  expected_schema?: Record<string, unknown>;
  rate_limit_rps?: number;
  drift_mode?: DriftMode;
  idempotency_ttl_seconds?: number;
}

export interface EndpointUpdate {
  name?: string;
  target_url?: string;
  expected_schema?: Record<string, unknown>;
  rate_limit_rps?: number;
  drift_mode?: DriftMode;
  idempotency_ttl_seconds?: number;
  is_active?: boolean;
}

export interface DeliveryAttemptResponse {
  id: string;
  attempt_number: number;
  status_code: number | null;
  latency_ms: number | null;
  response_body_snippet: string | null;
  error_message: string | null;
  created_at: string;
}

export interface EventSummaryResponse {
  id: string;
  endpoint_id: string;
  external_event_id: string;
  status: EventStatus;
  attempt_count: number;
  last_error: string | null;
  schema_patch_id: string | null;
  next_retry_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface EventDetailResponse extends EventSummaryResponse {
  raw_headers: Record<string, string>;
  raw_payload: Record<string, unknown>;
  patched_payload: Record<string, unknown> | null;
  drift_report: Array<Record<string, unknown>> | null;
  delivery_attempts: DeliveryAttemptResponse[];
}

export interface EventListResponse {
  items: EventSummaryResponse[];
  total: number;
  limit: number;
  offset: number;
}

export interface ReplayResponse {
  event: EventSummaryResponse;
  message: string;
}

export interface RenameOperation {
  op: "rename";
  source_path: string;
  target_path: string;
}

export interface CoerceTypeOperation {
  op: "coerce_type";
  path: string;
  target_type: "integer" | "number" | "boolean" | "string";
}

export interface SetDefaultOperation {
  op: "set_default";
  path: string;
  value: unknown;
}

export interface RemoveFieldOperation {
  op: "remove_field";
  path: string;
}

export type PatchOperation =
  | RenameOperation
  | CoerceTypeOperation
  | SetDefaultOperation
  | RemoveFieldOperation;

export interface SchemaPatchSummaryResponse {
  id: string;
  endpoint_id: string;
  schema_fingerprint: string;
  status: SchemaPatchStatus;
  approved: boolean;
  is_safe_auto_apply: boolean;
  quarantined_event_count: number;
  created_at: string;
  updated_at: string;
}

export interface SchemaPatchDetailResponse extends SchemaPatchSummaryResponse {
  field_mapping: Record<string, unknown>;
  drift_report: Array<Record<string, unknown>>;
  operations: Array<Record<string, unknown>>;
}

export interface SchemaPatchListResponse {
  items: SchemaPatchSummaryResponse[];
  total: number;
  limit: number;
  offset: number;
}

export interface SchemaPatchApproveRequest {
  operations?: PatchOperation[] | null;
  apply_quarantined?: boolean;
}

export interface SchemaPatchApproveResponse {
  patch: SchemaPatchDetailResponse;
  applied_count: number;
  failed_count: number;
  failed_event_ids: string[];
}

export interface SchemaPatchPreviewRequest {
  event_id?: string | null;
  operations?: PatchOperation[] | null;
}

export interface SchemaPatchPreviewResponse {
  event_id: string;
  operations: Array<Record<string, unknown>>;
  raw_payload: Record<string, unknown>;
  patched_payload: Record<string, unknown>;
  valid: boolean;
  apply_errors: string[];
  validation_errors: Array<Record<string, unknown>>;
}
