# HookGuard — High-Level Design (HLD)

> **Fault-Tolerant Webhook Proxy & Deterministic Schema-Drift Engine**  
> Version: `0.6.0` · Stack: FastAPI · SQLAlchemy 2.0 (async) · PostgreSQL 16 · Redis 7 · React 19 + TypeScript + Vite + Tailwind CSS v4

---

## 1. Executive Summary & Problem Statement

Production webhook integrations fail in predictable ways:
- **Duplicate deliveries:** Providers retry on timeouts, causing double charges or duplicate writes.
- **Unauthenticated / oversized traffic:** Forged or huge payloads waste CPU/RAM or spoof state.
- **Downstream outages & bursts:** Slow/failing targets drop events or trigger thundering-herd retry storms.
- **Silent schema drift:** Upstream providers rename keys (`amount` → `order_amount`) or change types (`1200` → `"1200"`), breaking strict consumers.

**HookGuard** sits as a durable, security-first proxy between webhook senders and downstream targets. It acknowledges valid webhooks quickly (`202 Accepted`), deduplicates atomically, detects and deterministically patches schema drift (zero AI/LLM calls), isolates unsafe drifts in quarantine, and delivers events asynchronously with retries, DLQ replay, SSRF protection, and per-endpoint rate limiting.

---

## 2. Full System Architecture

```mermaid
flowchart LR
  subgraph External["External Actors"]
    Sender["Webhook Provider\n(HMAC-SHA256 Signed)"]
    Operator["Operator / Engineer\n(Browser)"]
    Target["Downstream Target\n(HTTP/HTTPS Webhook)"]
  end

  subgraph Frontend["Operator Dashboard (frontend/ :5173)"]
    UI["React 19 + TS + Tailwind v4\nStrict Monochrome UI\nOverview | Endpoints | Events | Patches"]
    Proxy["Vite Dev Proxy\n(/api and /health -> :8000)"]
    UI --> Proxy
  end

  subgraph APIProcess["FastAPI Gateway (app.main :8000)"]
    Health["GET /health\n(Public Readiness Probe)"]
    Ingest["POST /ingest/{endpoint_id}\n(HMAC + Size Cap + Strict JSON)"]
    Mgmt["Management Routers (/api/*)\nOptional X-API-Key + Explicit CORS\nendpoints | events | schema-patches | stats"]
    Drift["Schema Drift & Patch Engine\n(schema_drift.py + patching.py\n100% Deterministic Stdlib)"]
    Ingest --> Drift
  end

  subgraph WorkerProcess["Async Delivery Worker (python -m app.worker)"]
    Claim["Claim Loop\nFOR UPDATE OF events SKIP LOCKED\n+ locked_at Lease Fencing"]
    Limiter["Rate Limit Check\n(Redis Lua Fixed Window)"]
    SSRF["SSRF Guard\n(Non-blocking DNS + IP Blocklist\nfollow_redirects=False)"]
    SenderClient["Shared httpx.AsyncClient\n(Canonical JSON + Outbound HMAC\n4 KB Capped Response Stream)"]
    Claim --> Limiter --> SSRF --> SenderClient
  end

  subgraph DataLayer["Data & State Infrastructure (Docker Compose)"]
    Redis["Redis 7-alpine (:6379, AOF)\nIdempotency: hookguard:idem:*\nRate Limit: hookguard:rl:*"]
    PG["PostgreSQL 16-alpine (:5433)\nendpoints | events\ndelivery_attempts | schema_patches"]
  end

  subgraph CI["Quality & Verification"]
    Tests["pytest Suite (67 Offline Tests)\n+ tsc --noEmit & vite build"]
    Mock["Local Mock Receiver\n(scripts/mock_receiver.py :9000)"]
  end

  Sender -->|"POST /ingest/{endpoint_id}"| Ingest
  Operator --> UI
  Proxy --> Health
  Proxy --> Mgmt

  Health -->|"SELECT 1"| PG
  Health -->|"PING"| Redis
  Ingest -->|"SET NX EX"| Redis
  Ingest -->|"Persist Event + Patch"| PG
  Mgmt -->|"CRUD / Replay / Approve"| PG

  Claim -->|"Short Claim & Outcome TXs"| PG
  Limiter -->|"Atomic EVAL INCR+EXPIRE"| Redis
  SenderClient -->|"Signed POST"| Target
  SenderClient -.->|"Local Dev Test"| Mock
```

### Runtime Processes
| Process | Entrypoint | Responsibility |
| --- | --- | --- |
| **API Server** | `uvicorn app.main:app --port 8000` | Public `/health`, authenticated `/ingest/{endpoint_id}`, operator `/api/*` APIs, startup schema bootstrap |
| **Delivery Worker** | `python -m app.worker` | Standalone async polling loop, rate limiting, SSRF validation, outbound signed HTTP delivery, retries, DLQ |
| **PostgreSQL 16** | `docker compose` (`127.0.0.1:5433:5432`) | Source of truth, durable job queue (`SKIP LOCKED`), immutable audit trail, patch registry |
| **Redis 7** | `docker compose` (`127.0.0.1:6379:6379`) | Fast atomic idempotency (`SET NX EX`) and per-endpoint RPS limiting (AOF enabled) |
| **Operator UI** | `cd frontend && npm run dev` (`:5173`) | Monochrome dashboard for telemetry, endpoint CRUD, event inspection/replay, schema patch review |

---

## 3. End-to-End High-Level Flows

### 3.1 Ingestion & Deterministic Schema-Drift Flow

```mermaid
flowchart TD
  Start["Inbound POST /ingest/{endpoint_id}"] --> CL{"Content-Length\n<= MAX_PAYLOAD_BYTES?"}
  CL -->|"No"| R413a["413 Payload Too Large"]
  CL -->|"Invalid"| R400a["400 Bad Request"]
  CL -->|"OK / Absent"| EP{"Endpoint exists\nand is_active?"}

  EP -->|"No"| R404["404 Not Found"]
  EP -->|"Yes"| Stream{"Stream body bytes\n<= MAX_PAYLOAD_BYTES?"}
  Stream -->|"Exceeded"| R413b["413 Payload Too Large"]
  Stream -->|"OK"| HMAC{"Constant-time\nHMAC-SHA256 valid?"}

  HMAC -->|"No"| R401["401 Unauthorized"]
  HMAC -->|"Yes"| Parse{"Strict UTF-8\nJSON object?\n(no NaN/Inf)"}
  Parse -->|"No"| R400b["400 Bad Request"]
  Parse -->|"Yes"| Key["Resolve Idempotency Key\nX-Idempotency-Key -> X-Webhook-Event-Id\n-> sha256(raw_body)"]

  Key --> Redis["Redis SET NX EX\nhookguard:idem:{ep}:{key}"]
  Redis -->|"Redis Error"| R503a["503 Fail Closed"]
  Redis -->|"Already Exists"| R200["200 duplicate"]
  Redis -->|"Claimed"| Schema{"expected_schema\nempty or matches?"}

  Schema -->|"Yes"| InsertOK["Insert Event\nstatus=PENDING\npatched_payload=NULL"]
  Schema -->|"Drift Detected"| FP["Compute SHA-256\ndrift_fingerprint\n+ Propose Safe Patch"]
  FP --> PatchRow["Get or Create SchemaPatch\n(savepoint-safe upsert)"]
  PatchRow --> Decide{"Patch APPROVED\nOR\n(PENDING_REVIEW &\nAUTO_APPLY & safe)?"}

  Decide -->|"No (QUARANTINE / REJECTED / unsafe)"| InsertQ["Insert Event\nstatus=QUARANTINED\nnext_retry_at=NULL"]
  Decide -->|"Yes"| Reval{"Apply on deepcopy &\nre-validate against\nexpected_schema?"}
  Reval -->|"Pass"| InsertPatched["Insert Event\nstatus=PENDING\npatched_payload=transformed"]
  Reval -->|"Fail"| InsertQ

  InsertOK --> Commit{"DB Commit"}
  InsertPatched --> Commit
  InsertQ --> Commit
  Commit -->|"IntegrityError"| R200b["200 duplicate\n(keep Redis key)"]
  Commit -->|"DB Error"| Rollback["Rollback + Delete Redis Key\n503 Please Retry"]
  Commit -->|"OK"| R202["202 Accepted\n(accepted or quarantined + patch_id)"]
```

### 3.2 Async Delivery, Rate Limiting & Retry Flow

```mermaid
flowchart TD
  Poll["Worker Poll Loop\n(every WORKER_POLL_INTERVAL_SECONDS)"] --> Claim["Short TX: SELECT ... FOR UPDATE\nOF events SKIP LOCKED\nStamp locked_at = now() & COMMIT"]
  Claim -->|"Empty"| Sleep["Interruptible Wait\n(SIGINT/SIGTERM wakes immediately)"]
  Sleep --> Poll

  Claim -->|"Batch of Snapshots"| Sem["Bounded Concurrency\nasyncio.Semaphore(WORKER_CONCURRENCY)"]
  Sem --> RL{"Redis Lua Limiter\nhookguard:rl:{ep}:{sec}\n<= rate_limit_rps?"}
  RL -->|"Throttled / Redis Down"| Defer["Fenced UPDATE:\nlocked_at=NULL, next_retry_at=now+delay\n(attempt_count unchanged)"]

  RL -->|"Allowed"| SSRF{"Re-validate target_url\nDNS + IPv4/IPv6 Blocklist"}
  SSRF -->|"Blocked"| DLQ["Outcome: DLQ\nstatus_code=NULL"]
  SSRF -->|"Allowed"| HTTP["Shared httpx.AsyncClient\nfollow_redirects=False\nCanonical JSON + Outbound HMAC\nStream <= 4 KB (snippet <= 1024 chars)"]

  HTTP -->|"2xx"| OK["Outcome: DELIVERED\nlast_error=NULL, next_retry_at=NULL"]
  HTTP -->|"408, 429, 5xx,\ntimeout/network"| Budget{"attempt_count + 1\n< MAX_DELIVERY_ATTEMPTS?"}
  Budget -->|"Yes"| Retry["Outcome: RETRYING\nnext_retry_at = now +\nExp Backoff + Jitter\n(or bounded Retry-After)"]
  Budget -->|"No"| DLQ
  HTTP -->|"3xx or other 4xx"| DLQ

  OK --> Record["Short Fenced Outcome TX\nWHERE id & status IN (PENDING,RETRYING)\nAND locked_at == claimed_locked_at\nInsert monotonic DeliveryAttempt"]
  Retry --> Record
  DLQ --> Record
  Defer --> Poll
  Record --> Poll
```

---

## 4. Key Architectural Decisions & Trade-offs

| Decision | Chosen Approach | Why (Trade-off) |
| --- | --- | --- |
| **Job Queue** | PostgreSQL `FOR UPDATE OF events SKIP LOCKED` + `locked_at` lease | Zero extra broker (no RabbitMQ/Celery ops burden), atomic job persistence with event state, safe multi-worker claiming, automatic crash recovery via stale lease expiry. Trade-off: polling latency (~1s) instead of push sockets, ideal for webhook volumes. |
| **Lock Discipline** | Claim → Commit → Deliver → Fenced Outcome TX | Never holds a Postgres row lock or connection open while awaiting slow external HTTP responses; avoids connection pool exhaustion. Lease fencing prevents stale tasks from overwriting reclaimed events. |
| **Idempotency** | Redis `SET NX EX` + DB `UNIQUE(endpoint_id, external_event_id)` | O(1) atomic deduplication on the hot path plus durable DB safety net if Redis loses keys. Fails closed (`503`) during Redis outages rather than silently allowing duplicates. |
| **Schema Drift Engine** | Pure Python stdlib validator + declarative ops (`no LLM`) | 100% deterministic, predictable, zero external API latency/cost, strict `bool` ≠ `int` handling, nesting-depth cap, and zero `$ref` SSRF risk. Trade-off: covers the core JSON Schema subset (`type`, `required`, `properties`, `items`, `enum`, `additionalProperties`). |
| **Patch Auditability** | Newly created `AUTO_APPLY` patches remain `PENDING_REVIEW` | Operators can inspect and reject auto-applied patches at any time; rejecting a patch immediately halts future auto-applies for that fingerprint. `events.raw_payload` is always immutable. |
| **Worker Process** | Standalone `python -m app.worker` | Isolates delivery traffic and timeouts from FastAPI ingestion latency and avoids `uvicorn --reload` killing or duplicating background polling loops. |
| **Replay History** | Reset `event.attempt_count = 0`; keep `delivery_attempts.attempt_number` monotonic | Fresh retry budget per replay while preserving collision-free, auditable lifetime attempt history (`COALESCE(MAX(attempt_number), 0) + 1`). |
| **Migrations** | Idempotent `migrations/001_init_schema.sql` | Zero extra dependencies, works identically on fresh and existing Module 1–4 databases; `create_all` still bootstraps dev environments smoothly. |
| **Dashboard UX** | Strict achromatic B&W React 19 SPA with Vite proxy | High-density developer tool aesthetic (zero color noise, zero heavy UI kit bloat), session-scoped optional `X-API-Key`, direct `#/events/<id>` and `#/patches/<id>` deep links. |

---

## 5. Security Architecture & Threat Model

| Threat | Control Implemented |
| --- | --- |
| **Spoofed webhooks** | Per-endpoint 256-bit CSPRNG secret (`secrets.token_hex(32)`), returned once on creation; verified with constant-time `hmac.compare_digest()` over raw request bytes **before** JSON parsing or touching Redis. |
| **Timing attacks on admin API** | `require_admin_api_key` compares UTF-8 encoded bytes via `hmac.compare_digest()` on all `/api/*` routes; non-ASCII headers return `401`, never `500`. |
| **Memory exhaustion / DoS** | Fast-path `Content-Length` check + bounded streaming read (`MAX_PAYLOAD_BYTES`, default 1 MiB) in ingest; unknown/inactive endpoints rejected (`404`) before streaming body into RAM; outbound response stream capped at 4 KB (1024-char snippet). |
| **SSRF & redirect bypass** | Non-blocking DNS resolution (`loop.getaddrinfo`) at **both** endpoint registration/update and delivery time (mitigates DNS rebinding); unwraps IPv4-mapped IPv6 (`::ffff:127.0.0.1`); blocks loopback (unless `ALLOW_LOCAL_TARGET_URLS=true`), RFC1918 private, link-local/`169.254.169.254`, multicast, unspecified, and reserved IPs; `follow_redirects=False` blocks `302` bypasses. |
| **Sensitive data leakage** | `SecretStr` wraps `DATABASE_URL`, `REDIS_URL`, and `ADMIN_API_KEY`; `signing_secret` is never returned by `GET`/`PATCH`; `sanitize_headers()` strips `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `x-hookguard-signature`, `x-api-key`; `/health` logs exception class names only and never exposes DSNs or stack traces. |
| **CORS misconfiguration** | `CORSMiddleware` registered only when `CORS_ALLOWED_ORIGINS` is non-empty; explicit origins only (wildcard `*` rejected on startup); `allow_credentials=False`. |
| **JSON & path injection** | Strict UTF-8 JSON object parser rejecting `NaN`/`Infinity`; schema nesting depth capped at `20`; dot-path validator rejects `..`, control chars, `__proto__`, `constructor`, `prototype`. |
| **API docs exposure in prod** | `/docs`, `/redoc`, and `/openapi.json` automatically disabled when `APP_ENV=production`. |
| **Client-side secret persistence** | Admin `X-API-Key` stored in `sessionStorage` (cleared when tab closes), sent only on `/api/*` requests (never `/health`). One-time `signing_secret` is never written to browser storage. |

---

## 6. Reliability & Failure Modes Matrix

| Failure Scenario | System Behavior |
| --- | --- |
| **Redis down during ingest** | Fails closed with `503 Service Unavailable`; never silently bypasses idempotency. |
| **Postgres down after Redis `SETNX`** | Rolls back DB TX, performs best-effort `DELETE` on the Redis key so the sender can safely retry, returns `503`. |
| **Redis down during worker rate limiting** | Fails safe by deferring the event (`next_retry_at = now + 2..2.5s`, `locked_at = NULL`) without burning `attempt_count` or flooding downstream. |
| **Worker crashes mid-delivery** | Lease expires after `WORKER_LEASE_TIMEOUT_SECONDS` (default 30s); another worker reclaims the row. If the crashed worker recovers late, the fenced `UPDATE` (`locked_at == claimed_locked_at`) rejects its stale write. |
| **Concurrent workers polling** | `FOR UPDATE OF events SKIP LOCKED` ensures each worker claims disjoint rows with zero double-delivery locks. |
| **Concurrent duplicate drifts** | Savepoint (`begin_nested()`) + `UNIQUE(endpoint_id, schema_fingerprint)` deduplicates cleanly onto one `schema_patches` row. |
| **Concurrent replay / approve / reject** | `SELECT ... FOR UPDATE` serializes state transitions and returns `409 Conflict` on invalid states. |
| **Downstream `408`/`429`/`5xx`/timeout** | Retries with capped exponential backoff + jitter (or bounded integer `Retry-After` on `429`/`503`) until `MAX_DELIVERY_ATTEMPTS`, then routes to `DLQ`. |
| **Downstream `4xx` / `3xx` / SSRF block** | Permanent failure routed directly to `DLQ` (no retry storm), recording a `delivery_attempts` row. |
| **Unsafe or failed auto-patch** | Fails safe to `QUARANTINED` (`next_retry_at = NULL`); `raw_payload` stays untouched for human review. |

---

## 7. Deployment Topology & Scaling Path

- **Local Development:** Docker Compose runs PostgreSQL `16-alpine` (`127.0.0.1:5433:5432`) and Redis `7-alpine` (`127.0.0.1:6379:6379`) with named volumes (`postgres_data`, `redis_data`), AOF persistence, password auth, and healthchecks. API (`:8000`), Worker, and Vite Dashboard (`:5173`) run as local processes.
- **Horizontal Scaling:**
  - Run multiple stateless FastAPI instances behind a TLS reverse proxy (Nginx / ALB).
  - Run multiple worker processes concurrently — `SKIP LOCKED` + lease fencing + Redis Lua RPS limits coordinate safely across processes with zero shared in-memory state.
- **Production Hardening Roadmap:**
  - Envelope-encrypt `endpoints.signing_secret` at rest (KMS).
  - Mount Redis ACL/secrets via file instead of CLI `--requirepass` args.
  - Adopt Alembic if multi-branch schema migrations grow beyond the single idempotent SQL file.
  - Partition `events` and `delivery_attempts` by month (`created_at`) for high-volume retention.
  - Pin resolved IP during HTTP connect for strict TOCTOU DNS-rebinding elimination.

---

## 8. Configuration Reference

| Variable | Default | Purpose |
| --- | --- | --- |
| `APP_NAME` | `HookGuard` | Service title |
| `APP_ENV` | `development` | `development` / `staging` / `production` (disables docs in prod) |
| `LOG_LEVEL` | `INFO` | `DEBUG` / `INFO` / `WARNING` / `ERROR` / `CRITICAL` |
| `SQL_ECHO` | `false` | SQLAlchemy SQL logging (off to prevent payload leaks) |
| `DATABASE_URL` | *(required)* | `postgresql+asyncpg://...` DSN (`SecretStr`) |
| `REDIS_URL` | *(required)* | `redis://...` or `rediss://...` DSN (`SecretStr`) |
| `MAX_PAYLOAD_BYTES` | `1048576` | Max raw inbound payload (1 MiB, max 10 MiB) |
| `DEFAULT_IDEMPOTENCY_TTL_SECONDS` | `86400` | Default Redis `SETNX` TTL (24h, max 7d) |
| `WORKER_POLL_INTERVAL_SECONDS` | `1.0` | Idle polling interval |
| `WORKER_BATCH_SIZE` | `20` | Max events claimed per batch |
| `WORKER_CONCURRENCY` | `10` | Max concurrent outbound HTTP requests |
| `WORKER_LEASE_TIMEOUT_SECONDS` | `30.0` | Stale `locked_at` recovery window |
| `DELIVERY_TIMEOUT_SECONDS` | `10.0` | Total outbound request timeout (`connect <= 5s`) |
| `MAX_DELIVERY_ATTEMPTS` | `5` | Retry budget per cycle before `DLQ` |
| `BASE_BACKOFF_SECONDS` | `2.0` | Initial exponential backoff base |
| `MAX_BACKOFF_SECONDS` | `300.0` | Backoff / `Retry-After` cap |
| `ALLOW_LOCAL_TARGET_URLS` | `false` | Permit loopback targets for local testing only |
| `DB_POOL_SIZE` / `DB_MAX_OVERFLOW` | `5` / `10` | Async SQLAlchemy connection pool sizing |
| `HEALTHCHECK_TIMEOUT_SECONDS` | `2.0` | Per-dependency `/health` timeout |
| `ADMIN_API_KEY` | *(blank)* | Optional `X-API-Key` guarding `/api/*` (`SecretStr`) |
| `CORS_ALLOWED_ORIGINS` | *(blank)* | Comma-separated explicit origins (no `*`) |

See [LLD.md](LLD.md) for ER diagrams, state machines, sequence diagrams, Redis keys, algorithms, API contracts, and frontend architecture.
