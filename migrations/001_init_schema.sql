-- HookGuard idempotent PostgreSQL 16 schema migration (Modules 1-4).
-- Safe to run on both a fresh database and an existing Module 1-4 database.

BEGIN;

-- 1. endpoints
CREATE TABLE IF NOT EXISTS endpoints (
  id UUID PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  target_url VARCHAR(2048) NOT NULL,
  signing_secret VARCHAR(255) NOT NULL,
  expected_schema JSON NOT NULL,
  rate_limit_rps INTEGER NOT NULL DEFAULT 10,
  idempotency_ttl_seconds INTEGER NOT NULL DEFAULT 86400,
  drift_mode VARCHAR(32) NOT NULL DEFAULT 'QUARANTINE',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ck_endpoints_rate_limit_positive CHECK (rate_limit_rps > 0),
  CONSTRAINT ck_endpoints_idempotency_ttl_positive CHECK (idempotency_ttl_seconds > 0),
  CONSTRAINT drift_mode CHECK (drift_mode IN ('AUTO_APPLY', 'QUARANTINE'))
);

ALTER TABLE endpoints
  ADD COLUMN IF NOT EXISTS idempotency_ttl_seconds INTEGER NOT NULL DEFAULT 86400;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ck_endpoints_rate_limit_positive'
  ) THEN
    ALTER TABLE endpoints
      ADD CONSTRAINT ck_endpoints_rate_limit_positive CHECK (rate_limit_rps > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ck_endpoints_idempotency_ttl_positive'
  ) THEN
    ALTER TABLE endpoints
      ADD CONSTRAINT ck_endpoints_idempotency_ttl_positive CHECK (idempotency_ttl_seconds > 0);
  END IF;
END $$;

-- 2. schema_patches (created before events so FK resolves on fresh DBs)
CREATE TABLE IF NOT EXISTS schema_patches (
  id UUID PRIMARY KEY,
  endpoint_id UUID NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
  schema_fingerprint VARCHAR(64) NOT NULL,
  field_mapping JSON NOT NULL DEFAULT '{}'::json,
  drift_report JSON NOT NULL DEFAULT '[]'::json,
  operations JSON NOT NULL DEFAULT '[]'::json,
  is_safe_auto_apply BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(32) NOT NULL DEFAULT 'PENDING_REVIEW',
  approved BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_schema_patches_endpoint_fingerprint UNIQUE (endpoint_id, schema_fingerprint),
  CONSTRAINT ck_schema_patches_status CHECK (status IN ('PENDING_REVIEW', 'APPROVED', 'REJECTED'))
);

ALTER TABLE schema_patches
  ADD COLUMN IF NOT EXISTS status VARCHAR(32) NOT NULL DEFAULT 'PENDING_REVIEW',
  ADD COLUMN IF NOT EXISTS drift_report JSON NOT NULL DEFAULT '[]'::json,
  ADD COLUMN IF NOT EXISTS operations JSON NOT NULL DEFAULT '[]'::json,
  ADD COLUMN IF NOT EXISTS is_safe_auto_apply BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ck_schema_patches_status'
  ) THEN
    ALTER TABLE schema_patches
      ADD CONSTRAINT ck_schema_patches_status
      CHECK (status IN ('PENDING_REVIEW', 'APPROVED', 'REJECTED'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'uq_schema_patches_endpoint_fingerprint'
  ) THEN
    ALTER TABLE schema_patches
      ADD CONSTRAINT uq_schema_patches_endpoint_fingerprint
      UNIQUE (endpoint_id, schema_fingerprint);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS ix_schema_patches_endpoint_id
  ON schema_patches (endpoint_id);
CREATE INDEX IF NOT EXISTS ix_schema_patches_schema_fingerprint
  ON schema_patches (schema_fingerprint);
CREATE INDEX IF NOT EXISTS ix_schema_patches_status
  ON schema_patches (status);

-- 3. events
CREATE TABLE IF NOT EXISTS events (
  id UUID PRIMARY KEY,
  endpoint_id UUID NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
  external_event_id VARCHAR(255) NOT NULL,
  raw_headers JSON NOT NULL DEFAULT '{}'::json,
  raw_payload JSON NOT NULL,
  patched_payload JSON NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NULL,
  drift_report JSON NULL,
  schema_patch_id UUID NULL REFERENCES schema_patches(id) ON DELETE SET NULL,
  next_retry_at TIMESTAMPTZ NULL DEFAULT now(),
  locked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_events_endpoint_external_id UNIQUE (endpoint_id, external_event_id),
  CONSTRAINT ck_events_attempt_count_non_negative CHECK (attempt_count >= 0),
  CONSTRAINT event_status CHECK (
    status IN ('PENDING', 'DELIVERED', 'RETRYING', 'DLQ', 'DRIFT_DETECTED', 'QUARANTINED')
  )
);

ALTER TABLE events
  ADD COLUMN IF NOT EXISTS raw_headers JSON NOT NULL DEFAULT '{}'::json,
  ADD COLUMN IF NOT EXISTS drift_report JSON NULL,
  ADD COLUMN IF NOT EXISTS schema_patch_id UUID NULL REFERENCES schema_patches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS ix_events_endpoint_id
  ON events (endpoint_id);
CREATE INDEX IF NOT EXISTS ix_events_external_event_id
  ON events (external_event_id);
CREATE INDEX IF NOT EXISTS ix_events_status
  ON events (status);
CREATE INDEX IF NOT EXISTS ix_events_schema_patch_id
  ON events (schema_patch_id);
CREATE INDEX IF NOT EXISTS ix_events_poll_due
  ON events (status, next_retry_at)
  WHERE status IN ('PENDING', 'RETRYING');

-- 4. delivery_attempts
CREATE TABLE IF NOT EXISTS delivery_attempts (
  id UUID PRIMARY KEY,
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL,
  status_code INTEGER NULL,
  latency_ms INTEGER NULL,
  response_body_snippet TEXT NULL,
  error_message TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ck_delivery_attempts_number_positive CHECK (attempt_number >= 1),
  CONSTRAINT ck_delivery_attempts_latency_non_negative CHECK (latency_ms IS NULL OR latency_ms >= 0)
);

ALTER TABLE delivery_attempts
  ADD COLUMN IF NOT EXISTS response_body_snippet TEXT NULL;

CREATE INDEX IF NOT EXISTS ix_delivery_attempts_event_id
  ON delivery_attempts (event_id);

COMMIT;
