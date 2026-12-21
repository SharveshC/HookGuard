# HookGuard — Low-Level Design (LLD)

> Detailed implementation blueprint matching the exact repository code (`v0.6.0`).  
> For system overview, trade-offs, threat model, and deployment topology, see [HLD.md](HLD.md).

---

## 1. Repository Module Map

```text
webhook/
  app/
    main.py                  # FastAPI app, lifespan (create_all + Redis), CORS, GET /health
    worker.py                # Standalone async delivery worker (SKIP LOCKED, fencing, signals)
    core/
      config.py              # Pydantic Settings (SecretStr DSNs, scheme/CORS validators)
    db/
      database.py            # AsyncEngine (pool_pre_ping, recycle=1800), AsyncSessionLocal, Base, get_db
      models.py              # Endpoint, Event, DeliveryAttempt, SchemaPatch + Enums
    api/
      deps.py                # get_redis, require_admin_api_key (UTF-8 hmac.compare_digest)
      endpoints.py           # POST/GET /api/endpoints, GET/PATCH /api/endpoints/{id}
      ingest.py              # POST /ingest/{endpoint_id} (9-step secure pipeline)
      events.py              # GET /api/events, GET /api/events/{id}, POST /api/events/{id}/replay
      schema_patches.py      # GET list/detail, POST preview/approve/reject
      stats.py               # GET /api/stats (all EventStatus keys initialized to 0)
    schemas/
      endpoints.py           # EndpointCreate, EndpointUpdate, EndpointResponse, EndpointCreatedResponse
      events.py              # DeliveryAttemptResponse, EventSummary/Detail/ListResponse, ReplayResponse
      ingest.py              # IngestResponse (accepted | duplicate | quarantined + patch_id)
      schema_patches.py      # PatchOperation union, SchemaPatch*Request/Response
    services/
      security.py            # CSPRNG secret gen, canonical JSON, HMAC sign/verify, header sanitizer
      idempotency.py         # Key builder, header resolver (body SHA-256 fallback), SET NX EX, DELETE
      ssrf.py                # Non-blocking DNS + IPv4/IPv6/IPv4-mapped blocklist
      rate_limit.py          # Atomic Redis Lua fixed-window RPS limiter
      delivery.py            # DeliverySnapshot/Outcome, backoff+jitter, 4 KB streaming POST
      schema_drift.py        # Stdlib validator, max depth=20, bool!=int, SHA-256 drift_fingerprint
      patching.py            # Lossless coercions, 2-pass rename heuristic, immutable apply, savepoint upsert
  migrations/
    001_init_schema.sql      # Idempotent Postgres 16 DDL matching app/db/models.py
  frontend/
    vite.config.ts           # Dev proxy: /api & /health -> http://127.0.0.1:8000
    index.html               # Geist & Geist Mono fonts, dark black canvas
    src/
      index.css              # Monochrome tokens, color-scheme: dark, reduced-motion keyframes
      App.tsx                # 220px sidebar, 48px header, hash routing, 401 API key modal
      types/api.ts           # Exact TypeScript mirrors of Pydantic schemas
      lib/
        api.ts               # Fetch wrapper, string & 422 array detail formatter, sessionStorage key
        format.ts            # Date/relative time, ID truncation, JSON parse/pretty, clipboard
        motion.ts            # usePrefersReducedMotion, useMagnetic, useVelocityTilt, useGlidingIndicator, useWatchedEndpoints
      components/
        StatusBadge.tsx      # Geometric monochrome badges (Event, Patch, DriftMode, Active)
        ErrorBanner.tsx      # Left-accent monochrome HTTP error banner
        JsonBlock.tsx        # Code panel with line/byte meta & ActionButton copy
        Modal.tsx            # Origin-aware dialog & right-edge slide-over drawer
        MotionPrimitives.tsx # SquashSwitch, HoldToConfirmButton, ActionButton, Skeleton, ExpandableSearch, LiquidHeartButton
      pages/
        OverviewPage.tsx     # Collapsed KPI strip, Event Distribution bars, System Telemetry
        EndpointsPage.tsx    # CRUD, pin/watch (localStorage), expandable search, secret reveal card
        EventsPage.tsx       # Gliding tabs, filters, raw vs patched diff pane, headers KV, timeline, replay
        SchemaPatchesPage.tsx# Gliding tabs, numbered ops pipeline, preview, approve & apply, hold-to-reject
  scripts/
    mock_receiver.py         # Stdlib HTTP receiver (:9000, --mode 200|302|400|429|500, --secret)
  tests/                     # 67 offline pytest unit & API guard tests
  .github/workflows/ci.yml   # Python 3.12 pytest + Node 22 tsc & vite build
  docker-compose.yml         # Postgres 16-alpine (:5433) + Redis 7-alpine (:6379)
```

---

## 2. Database Schema & ER Diagram (`app/db/models.py`, `migrations/001_init_schema.sql`)

```mermaid
erDiagram
  endpoints ||--o{ events : "has many (CASCADE)"
  endpoints ||--o{ schema_patches : "has many (CASCADE)"
  schema_patches ||--o{ events : "links (SET NULL)"
  events ||--o{ delivery_attempts : "has many (CASCADE)"

  endpoints {
    uuid id PK "default uuid4"
    varchar_255 name "NOT NULL"
    varchar_2048 target_url "NOT NULL"
    varchar_255 signing_secret "NOT NULL (never returned on GET/PATCH)"
    json expected_schema "NOT NULL (empty {} = pass-through)"
    integer rate_limit_rps "NOT NULL DEFAULT 10 CHECK > 0"
    integer idempotency_ttl_seconds "NOT NULL DEFAULT 86400 CHECK > 0"
    varchar_32 drift_mode "NOT NULL DEFAULT QUARANTINE CHECK (AUTO_APPLY|QUARANTINE)"
    boolean is_active "NOT NULL DEFAULT true"
    timestamptz created_at "NOT NULL DEFAULT now()"
  }

  schema_patches {
    uuid id PK "default uuid4"
    uuid endpoint_id FK "NOT NULL IDX"
    varchar_64 schema_fingerprint "NOT NULL IDX (SHA-256 hex)"
    json field_mapping "NOT NULL DEFAULT {}"
    json drift_report "NOT NULL DEFAULT []"
    json operations "NOT NULL DEFAULT []"
    boolean is_safe_auto_apply "NOT NULL DEFAULT false"
    varchar_32 status "NOT NULL DEFAULT PENDING_REVIEW IDX CHECK"
    boolean approved "NOT NULL DEFAULT false"
    timestamptz created_at "NOT NULL DEFAULT now()"
    timestamptz updated_at "NOT NULL DEFAULT now()"
  }

  events {
    uuid id PK "default uuid4"
    uuid endpoint_id FK "NOT NULL IDX"
    varchar_255 external_event_id "NOT NULL IDX (idempotency key)"
    json raw_headers "NOT NULL DEFAULT {} (sanitized)"
    json raw_payload "NOT NULL (immutable)"
    json patched_payload "NULL"
    varchar_32 status "NOT NULL DEFAULT PENDING IDX CHECK"
    integer attempt_count "NOT NULL DEFAULT 0 CHECK >= 0"
    text last_error "NULL"
    json drift_report "NULL"
    uuid schema_patch_id FK "NULL IDX (ON DELETE SET NULL)"
    timestamptz next_retry_at "NULL DEFAULT now() (partial poll IDX)"
    timestamptz locked_at "NULL (lease timestamp)"
    timestamptz created_at "NOT NULL DEFAULT now()"
    timestamptz updated_at "NOT NULL DEFAULT now()"
  }

  delivery_attempts {
    uuid id PK "default uuid4"
    uuid event_id FK "NOT NULL IDX"
    integer attempt_number "NOT NULL CHECK >= 1 (monotonic per event)"
    integer status_code "NULL (HTTP status or NULL on network/SSRF)"
    integer latency_ms "NULL CHECK NULL OR >= 0"
    text response_body_snippet "NULL (max 1024 chars)"
    text error_message "NULL"
    timestamptz created_at "NOT NULL DEFAULT now()"
  }
```

### Constraints & Indexes
| Table | Name | Definition | Purpose |
| --- | --- | --- | --- |
| `endpoints` | `ck_endpoints_rate_limit_positive` | `CHECK (rate_limit_rps > 0)` | Prevent invalid RPS limiter config |
| `endpoints` | `ck_endpoints_idempotency_ttl_positive` | `CHECK (idempotency_ttl_seconds > 0)` | Prevent invalid Redis TTL |
| `endpoints` | `drift_mode` | `CHECK (drift_mode IN ('AUTO_APPLY', 'QUARANTINE'))` | Evolve-safe non-native enum |
| `schema_patches` | `uq_schema_patches_endpoint_fingerprint` | `UNIQUE (endpoint_id, schema_fingerprint)` | Deduplicate identical drift shapes |
| `schema_patches` | `ck_schema_patches_status` | `CHECK (status IN ('PENDING_REVIEW', 'APPROVED', 'REJECTED'))` | Enforce patch lifecycle states |
| `schema_patches` | `ix_schema_patches_status` | `INDEX (status)` | Fast review queue filtering |
| `events` | `uq_events_endpoint_external_id` | `UNIQUE (endpoint_id, external_event_id)` | DB-level idempotency safety net |
| `events` | `ck_events_attempt_count_non_negative` | `CHECK (attempt_count >= 0)` | Protect retry counter integrity |
| `events` | `event_status` | `CHECK (status IN ('PENDING','DELIVERED','RETRYING','DLQ','DRIFT_DETECTED','QUARANTINED'))` | Evolve-safe non-native enum |
| `events` | `ix_events_poll_due` | `INDEX (status, next_retry_at) WHERE status IN ('PENDING','RETRYING')` | Fast worker claim query (ignores `DELIVERED`/`DLQ`/`QUARANTINED`) |
| `events` | `ix_events_schema_patch_id` | `INDEX (schema_patch_id)` | Fast patch preview & grouped counts |
| `delivery_attempts` | `ck_delivery_attempts_number_positive` | `CHECK (attempt_number >= 1)` | Enforce 1-indexed monotonic attempts |
| `delivery_attempts` | `ck_delivery_attempts_latency_non_negative` | `CHECK (latency_ms IS NULL OR latency_ms >= 0)` | Valid latency measurement |

---

## 3. Redis Keyspace & Atomic Lua Script

| Purpose | Key Pattern | Command / Script | TTL | On Redis Error |
| --- | --- | --- | --- | --- |
| **Idempotency** | `hookguard:idem:{endpoint_id}:{idempotency_key}` | `SET key "1" NX EX <ttl>` (rollback: `DELETE key`) | `endpoint.idempotency_ttl_seconds` (default `86400s`, `1..604800s`) | **Fail closed** (`HTTP 503`) |
| **Rate Limiting** | `hookguard:rl:{endpoint_id}:{epoch_second}` | Atomic Lua script (`INCR` + `EXPIRE 2` on first hit) | `2s` | **Fail safe** (defer event `2.0..2.5s`, no attempt burned) |

```lua
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return count
```
*Why Lua?* Eliminates the crash window between `INCR` and `EXPIRE` that could otherwise leave a permanent rate-limit counter blocking an endpoint forever.

---

## 4. State Machines

### 4.1 `EventStatus` Lifecycle

```mermaid
stateDiagram-v2
  [*] --> PENDING : "Valid payload / empty schema / safe AUTO_APPLY / APPROVED patch"
  [*] --> QUARANTINED : "Drift in QUARANTINE / REJECTED patch / unsafe or failed patch"

  PENDING --> DELIVERED : "HTTP 2xx"
  PENDING --> RETRYING : "408 / 429 / 5xx / timeout / net error (attempt < max)"
  PENDING --> DLQ : "3xx / 4xx / SSRF / attempts exhausted"

  RETRYING --> DELIVERED : "HTTP 2xx"
  RETRYING --> RETRYING : "Retryable error (attempt < max)"
  RETRYING --> DLQ : "3xx / 4xx / SSRF / attempts exhausted"

  QUARANTINED --> PENDING : "Patch approved & valid (POST /approve)\nOR Replay with approved valid patch"
  DLQ --> PENDING : "POST /api/events/{id}/replay\n(resets attempt_count=0; attempt_number stays monotonic)"

  DELIVERED --> [*]
```

*(Note: `DRIFT_DETECTED` exists in the `EventStatus` enum and CHECK constraint for forward compatibility; current Module 4 ingestion writes either `PENDING` when auto-patched or `QUARANTINED` when held for review. Rate-limit defers keep status as `PENDING`/`RETRYING` and only release `locked_at` + bump `next_retry_at`.)*

### 4.2 `SchemaPatchStatus` Lifecycle

```mermaid
stateDiagram-v2
  [*] --> PENDING_REVIEW : "First drift for (endpoint_id, schema_fingerprint)\n(incl. AUTO_APPLY patches for auditability)"
  PENDING_REVIEW --> APPROVED : "POST /api/schema-patches/{id}/approve\n(SELECT ... FOR UPDATE)"
  PENDING_REVIEW --> REJECTED : "POST /api/schema-patches/{id}/reject\n(SELECT ... FOR UPDATE; halts future auto-applies)"
  APPROVED --> [*] : "Repeat approve/reject -> 409 Conflict"
  REJECTED --> [*] : "Repeat approve/reject -> 409 Conflict"
```

---

## 5. Detailed Sequence Diagrams

### 5.1 Inbound Webhook Ingestion (`POST /ingest/{endpoint_id}`)

```mermaid
sequenceDiagram
  autonumber
  actor Sender
  participant API as FastAPI (ingest.py)
  participant DB as PostgreSQL
  participant Redis as Redis 7
  participant Drift as schema_drift + patching

  Sender->>API: POST /ingest/{endpoint_id} + X-HookGuard-Signature
  API->>API: 1. _check_content_length() (400 invalid / 413 > MAX_PAYLOAD_BYTES)
  API->>DB: 2. SELECT endpoints WHERE id = endpoint_id
  DB-->>API: Endpoint (404 if missing or inactive)
  API->>API: 3. _read_bounded_body() streaming cap (413 if exceeded)
  API->>API: 4. verify_hmac_signature() constant-time (401 if invalid)
  API->>API: 5. _parse_strict_json_object() UTF-8, no NaN/Inf, dict (400)
  API->>API: 6. resolve_idempotency_key() (header or sha256:body_hex, 400 if bad)
  API->>Redis: 7. SET hookguard:idem:{ep}:{key} "1" NX EX ttl
  alt Redis error
    Redis-->>API: RedisError / TimeoutError
    API-->>Sender: 503 Idempotency store unavailable
  else Duplicate
    Redis-->>API: None
    API-->>Sender: 200 {status: "duplicate"}
  end
  Redis-->>API: OK (claimed)

  API->>Drift: 8. detect_schema_drift(payload, endpoint.expected_schema)
  opt Drift findings non-empty
    Drift->>Drift: compute_drift_fingerprint() + propose_patch()
    API->>DB: get_or_create_schema_patch() (savepoint begin_nested)
    opt Patch APPROVED or (PENDING_REVIEW + AUTO_APPLY + is_safe)
      API->>Drift: evaluate_patch_on_payload(raw_payload, patch.operations, expected_schema)
    end
  end

  API->>DB: INSERT Event (sanitized raw_headers, immutable raw_payload) & COMMIT
  alt IntegrityError
    API->>DB: ROLLBACK
    API-->>Sender: 200 {status: "duplicate"} (keep Redis key)
  else SQLAlchemyError / OSError
    API->>DB: ROLLBACK
    API->>Redis: Best-effort DELETE hookguard:idem:{ep}:{key}
    API-->>Sender: 503 Event persistence failed; please retry
  end
  DB-->>API: COMMIT OK
  API-->>Sender: 202 {event_id, status: "accepted"|"quarantined", idempotency_key, patch_id}
```

### 5.2 Worker Claim, Rate Limit, SSRF, Delivery & Fenced Outcome

```mermaid
sequenceDiagram
  autonumber
  participant Worker as app/worker.py
  participant DB as PostgreSQL
  participant Redis as Redis 7
  participant SSRF as ssrf.py
  participant Target as Downstream Target

  Worker->>DB: BEGIN - SELECT Event, Endpoint (active, due, lease free) FOR UPDATE OF events SKIP LOCKED
  Worker->>DB: Fetch MAX(attempt_number) per event_id; SET locked_at = now()
  Worker->>DB: COMMIT (releases row locks before HTTP!)

  par Up to WORKER_CONCURRENCY (asyncio.Semaphore)
    Worker->>Redis: EVAL Lua INCR/EXPIRE hookguard:rl:{ep}:{sec}
    alt Over limit or Redis error
      Worker->>DB: Fenced UPDATE events SET locked_at=NULL, next_retry_at=now+delay
    else Allowed
      Worker->>SSRF: validate_target_url(target_url, allow_local)
      alt SSRF blocked
        SSRF-->>Worker: SSRFBlockedError
        Note over Worker: Outcome = DLQ (status_code=NULL)
      else Safe URL
        Worker->>Worker: serialize_canonical_json() + compute_hmac_signature()
        Worker->>Target: httpx.stream POST (follow_redirects=False)
        Target-->>Worker: Status + Headers + Body (read <= 4 KB, snippet <= 1024 chars)
      end
      Worker->>DB: BEGIN: Fenced UPDATE events WHERE id & status IN (PENDING,RETRYING) AND locked_at==claimed
      alt Row updated (lease still owned)
        Worker->>DB: SELECT COALESCE(MAX(attempt_number),0)+1 & INSERT DeliveryAttempt
        Worker->>DB: COMMIT
      else 0 rows (stale lease)
        Note over Worker: Log warning & discard stale write
      end
    end
  end
```

### 5.3 Patch Approval & Bulk Quarantine Re-queue

```mermaid
sequenceDiagram
  autonumber
  actor Op as Operator (UI)
  participant API as schema_patches.py
  participant DB as PostgreSQL
  participant Engine as patching.py

  Op->>API: POST /api/schema-patches/{patch_id}/approve {apply_quarantined: true}
  API->>DB: SELECT SchemaPatch WHERE id=... FOR UPDATE
  alt Not found / Not PENDING_REVIEW
    API-->>Op: 404 or 409 Conflict
  end
  API->>DB: Load current Endpoint.expected_schema
  API->>Engine: order_operations(ops) (rename -> coerce -> default -> remove)
  API->>DB: SET status=APPROVED, approved=true, operations, field_mapping
  API->>DB: SELECT Event WHERE schema_patch_id & status=QUARANTINED FOR UPDATE
  loop Each quarantined event
    API->>Engine: evaluate_patch_on_payload(event.raw_payload, ops, expected_schema)
    alt Valid
      API->>DB: SET patched_payload, status=PENDING, attempt_count=0, last_error=NULL, next_retry_at=now, locked_at=NULL
    else Invalid
      API->>DB: Keep QUARANTINED, record last_error, append to failed_event_ids
    end
  end
  API->>DB: COMMIT
  API-->>Op: 200 {patch, applied_count, failed_count, failed_event_ids}
```

### 5.4 Replay Guard (`POST /api/events/{event_id}/replay`)

```mermaid
sequenceDiagram
  autonumber
  actor Op as Operator
  participant API as events.py
  participant DB as PostgreSQL
  participant Drift as schema_drift + patching

  Op->>API: POST /api/events/{event_id}/replay
  API->>DB: SELECT Event WHERE id=... FOR UPDATE
  alt Missing / Not DLQ or QUARANTINED
    API-->>Op: 404 or 409 Conflict
  end
  opt status == QUARANTINED
    API->>DB: Load Endpoint.expected_schema
    API->>Drift: Check existing patched_payload valid
    alt Not valid
      API->>DB: Load Event.schema_patch
      alt Missing or not APPROVED
        API-->>Op: 409 Patch approval required
      end
      API->>Drift: evaluate_patch_on_payload(raw_payload, patch.operations, expected_schema)
      alt Still invalid
        API-->>Op: 409 Approved patch does not satisfy current expected_schema
      end
      API->>DB: SET event.patched_payload = patched
    end
  end
  API->>DB: SET status=PENDING, attempt_count=0, last_error=NULL, next_retry_at=now, locked_at=NULL & COMMIT
  API-->>Op: 202 {event, message: "Event re-queued for delivery."}
```

---

## 6. Core Algorithms & Data Structures

### 6.1 Schema Validation & Fingerprinting (`app/services/schema_drift.py`)
- **Supported subset:** `type` (`object`, `array`, `string`, `integer`, `number`, `boolean`, `null`), `required`, `properties`, `items`, `enum`, `additionalProperties`.
- **Empty schema `{}`:** Pass-through (zero findings).
- **Max depth:** `MAX_SCHEMA_DEPTH = 20` (both `validate_schema_definition` and runtime payload traversal).
- **Strict typing:** `isinstance(v, bool)` matches `boolean` **only** (never `integer`/`number`). Non-finite floats (`NaN`, `Infinity`) fail `number`. `enum` uses strict `_values_equal_strict` so `True != 1` and `False != 0`.
- **Undeclared object keys:** When `properties` is defined, undeclared keys emit `unexpected_field` **unless** `additionalProperties: true` is explicitly set (ensures keys like `order_amount` surface for rename proposals).
- **Fingerprint:** `SHA-256` over canonical sorted unique tuples `(kind, normalized_path, json(expected_type), actual_type)` where array indices (`[0]`, `[3]`) normalize to `[*]`. Volatile runtime values are excluded so identical drift shapes collapse to one `schema_patches` row.

### 6.2 Declarative Patch Engine (`app/services/patching.py`)
- **Operation execution order (always enforced):** `rename` → `coerce_type` → `set_default` → `remove_field` (sorted stably by path inside each group).
- **Dot-path safety:** Rejects empty segments, control chars, `..`, `__proto__`, `constructor`, `prototype`.
- **Immutability:** Always runs on `copy.deepcopy(raw_payload)`.
- **`set_default`:** Skips existing keys **even when value is `None`**.
- **2-Pass Rename Heuristic (same parent object only):**
  1. Exact normalized match (`camelCase` / `PascalCase` / `kebab-case` / `snake_case` → compact lowercase alphanumeric).
  2. Suffix/prefix token match **only** when bijectively unambiguous (1 candidate unexpected ↔ 1 competing missing field).
- **Lossless Coercion Matrix:**

| Target Type | Accepted Inputs | Rejected Inputs |
| --- | --- | --- |
| `integer` | `int` (non-`bool`), `str` matching `^[+-]?\d+$` | `bool`, `float`, `"12.5"`, `"abc"`, `""` |
| `number` | `int` (non-`bool`), finite `float`, `str` matching `^[+-]?(?:\d+\.?\d*\|\.\d+)$` | `bool`, `NaN`, `Infinity`, `"-inf"`, `"abc"`, `""` |
| `boolean` | `bool`, `"true"`/`"false"` (case-insensitive) | `"1"`, `"0"`, `"yes"`, `int` |
| `string` | `str`, `bool` (`"true"`/`"false"`), `int`, finite `float` | `dict`, `list`, `None`, `NaN`/`Infinity` |

- **`is_safe_auto_apply`:** `True` **only** when `proposed_ops` is non-empty, no ambiguous/unmatched/enum/depth findings remain, no apply errors occur, **and** post-patch re-validation returns zero findings.

### 6.3 Outbound SSRF, Signing & Backoff (`ssrf.py`, `security.py`, `delivery.py`)
- **SSRF IP policy:** Unwraps `IPv6Address.ipv4_mapped`; always blocks link-local/`169.254.169.254`, multicast, unspecified, reserved, and RFC1918 private; blocks loopback unless `allow_local=True`.
- **Canonical outbound JSON:** `json.dumps(payload, separators=(",", ":"), sort_keys=True, ensure_ascii=False).encode("utf-8")`.
- **Backoff formula:** If status is `429`/`503` and `Retry-After` is a valid positive integer, use `min(float(seconds), max_backoff)`. Otherwise `capped = min(max_backoff, base * 2^(attempt_count - 1))`, return `random.uniform(capped * 0.5, capped)`.
- **Response streaming cap:** `MAX_RESPONSE_READ_BYTES = 4096` bytes read via `response.aiter_bytes()`, UTF-8 decoded (`errors="replace"`), truncated to `MAX_RESPONSE_SNIPPET_CHARS = 1024` chars.

---

## 7. API & HTTP Header Contracts

### 7.1 Endpoints
| Method & Path | Auth | Query / Body | Responses |
| --- | --- | --- | --- |
| `GET /health` | Public | — | `200`/`503`: `{status, postgres, redis}` |
| `POST /ingest/{endpoint_id}` | HMAC | Raw JSON object + `X-HookGuard-Signature` | `202` `accepted`/`quarantined`, `200` `duplicate`, `400`, `401`, `404`, `413`, `503` |
| `GET /api/stats` | Admin Key* | — | `200`: `{events_by_status, total_events, pending_review_patches, active_endpoints, total_endpoints}` |
| `POST /api/endpoints` | Admin Key* | `EndpointCreate` | `201`: `EndpointCreatedResponse` (secret once), `400` SSRF/schema |
| `GET /api/endpoints` | Admin Key* | — | `200`: `EndpointResponse[]` (no secret) |
| `GET /api/endpoints/{id}` | Admin Key* | — | `200`: `EndpointResponse`, `404` |
| `PATCH /api/endpoints/{id}` | Admin Key* | `EndpointUpdate` (partial, no nulls) | `200`: `EndpointResponse`, `400`, `404` |
| `GET /api/events` | Admin Key* | `endpoint_id`, `status`, `schema_patch_id`, `limit` (`1..200`), `offset` | `200`: `{items, total, limit, offset}` |
| `GET /api/events/{id}` | Admin Key* | — | `200`: `EventDetailResponse` (+ ordered `delivery_attempts`), `404` |
| `POST /api/events/{id}/replay` | Admin Key* | — | `202`: `{event, message}`, `404`, `409` |
| `GET /api/schema-patches` | Admin Key* | `endpoint_id`, `status`, `limit` (`1..200`), `offset` | `200`: `{items, total, limit, offset}` (grouped `quarantined_event_count`) |
| `GET /api/schema-patches/{id}` | Admin Key* | — | `200`: `SchemaPatchDetailResponse`, `404` |
| `POST /api/schema-patches/{id}/preview` | Admin Key* | `{event_id?, operations?}` | `200`: `{event_id, operations, raw_payload, patched_payload, valid, apply_errors, validation_errors}`, `404` |
| `POST /api/schema-patches/{id}/approve` | Admin Key* | `{operations?, apply_quarantined}` | `200`: `{patch, applied_count, failed_count, failed_event_ids}`, `404`, `409` |
| `POST /api/schema-patches/{id}/reject` | Admin Key* | — | `200`: `SchemaPatchDetailResponse`, `404`, `409` |

*\*Admin Key (`X-API-Key`) enforced only when `ADMIN_API_KEY` is non-blank.*

### 7.2 HTTP Headers
| Direction | Header | Behavior |
| --- | --- | --- |
| **Inbound Ingest** | `X-HookGuard-Signature` | Required: `sha256=<64-hex>` |
| **Inbound Ingest** | `X-Idempotency-Key` / `X-Webhook-Event-Id` | Optional (`1..255` chars, no control chars); fallback `sha256:<body_hex>` |
| **Inbound Admin** | `X-API-Key` | Required on `/api/*` when `ADMIN_API_KEY` is set |
| **Outbound Delivery** | `Content-Type` | `application/json` |
| **Outbound Delivery** | `X-HookGuard-Signature` | `sha256=<hex>` over canonical serialized bytes |
| **Outbound Delivery** | `X-HookGuard-Event-Id` | HookGuard `events.id` (UUID) |
| **Outbound Delivery** | `X-HookGuard-Idempotency-Key` | `events.external_event_id` |
| **Outbound Delivery** | `X-HookGuard-Attempt` | Monotonic attempt number |
| **Stripped before DB** | `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `x-hookguard-signature`, `x-api-key` | Removed by `sanitize_headers()` |

---

## 8. Frontend Low-Level Architecture (`frontend/src/`)

```mermaid
flowchart TD
  App["App.tsx\nHash Router (#/overview, #/endpoints,\n#/events/:id, #/patches/:id)\n220px Sidebar + 48px Header\n401 API Key Modal"]
  Api["lib/api.ts\nTyped fetch + X-API-Key (sessionStorage)\nNormalizes string & 422 array detail\nTriggers 401 handler on /api/* only"]
  Motion["lib/motion.ts + MotionPrimitives.tsx\nReduced-motion aware pure React/CSS\n(SquashSwitch, HoldToConfirm, Magnetic,\nGlidingIndicator, Skeleton, ActionButton,\nOrigin Modal, ExpandableSearch,\nVelocityTilt, LiquidHeart pin)"]

  Overview["OverviewPage\nKPI strip + distribution bars\n+ system telemetry"]
  Endpoints["EndpointsPage\nCRUD + one-time secret card\n+ sparse PATCH + local pin sort"]
  Events["EventsPage\nStatus tabs + search + diff pane\n+ headers KV + timeline + replay"]
  Patches["SchemaPatchesPage\nStatus tabs + numbered ops pipeline\n+ preview + approve + hold-to-reject"]

  App --> Overview
  App --> Endpoints
  App --> Events
  App --> Patches
  Overview --> Api
  Endpoints --> Api
  Events --> Api
  Patches --> Api
  App --> Motion
  Endpoints --> Motion
  Events --> Motion
  Patches --> Motion
  Overview --> Motion
```

- **Strict monochrome palette:** Pure achromatic tokens (`R = G = B`: `#000000` canvas, `#050505` sidebar/code, `#0A0A0A` surfaces, `#1F1F1F` hairlines, `#8A8A8A`–`#A1A1A1` muted text, `#FFFFFF` primary ink/CTAs). `color-scheme: dark` on `:root`.
- **Client-side storage:**
  - `sessionStorage["hookguard_admin_api_key"]`: optional `X-API-Key` (cleared on tab close).
  - `localStorage["hookguard_watched_endpoints"]`: pinned endpoint UUIDs sorted to top of Endpoints table.
- **No external UI kits / zero runtime bloat:** Only `react`, `react-dom`, and `lucide-react`.

---

## 9. Test Suite & CI Pipeline

```mermaid
flowchart LR
  Push["git push / PR -> main"] --> BE["Backend Job (Python 3.12)\npip install -r requirements-dev.txt\npytest -v (67 offline tests)"]
  Push --> FE["Frontend Job (Node 22)\nnpm ci\nnpx tsc --noEmit\nnpm run build"]
```

| Test File | What It Covers |
| --- | --- |
| `tests/test_schema_drift.py` | Empty `{}` pass-through, valid payloads, `bool` vs `int`/`number` (`type` + `enum`), `additionalProperties` omitted vs `true`, nested/array paths, fingerprint determinism, max depth cap, invalid schema rejection |
| `tests/test_patching.py` | Lossless vs lossy coercion (incl. `NaN`/`Infinity`), `rename -> coerce_type -> set_default -> remove_field` ordering, post-rename coerce target, `set_default` skipping `None`, ambiguous rename refusal, `raw_payload` immutability, post-patch re-validation failure |
| `tests/test_delivery_and_security.py` | HMAC sign/verify round-trip, header sanitization, idempotency key resolution & validation, SSRF IPv4/IPv6/IPv4-mapped/metadata blocklist, backoff + jitter + `Retry-After` bounds, snippet truncation |
| `tests/test_api_guards.py` | Blank/whitespace `ADMIN_API_KEY`, Unicode/raw non-ASCII `X-API-Key` (`401`, not `500`), missing/wrong/valid key, `/health` & `/ingest` exempt, `PATCH` SSRF `400`, replay `409`, duplicate approve/reject `409`, cross-endpoint `preview` `404`, `GET /api/stats` 6 keys, explicit CORS & `*` rejection |
