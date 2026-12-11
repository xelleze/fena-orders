# Architecture

How Fena Orders is built locally, how it would run in production, and how it behaves when parts of
it fail. The reasoning behind each choice is in the [ADRs](adr/); the business rules are in
[business-requirements.md](business-requirements.md).

## Local architecture (implemented)

```mermaid
flowchart LR
    B["Browser<br/>storefront and order management"]
    WEB["Web<br/>React, served by Vite or nginx"]
    API["API<br/>Elysia on Node.js"]
    WK["Worker<br/>pg-boss consumers and schedules"]
    MIG["migrate<br/>one-off deployment step"]
    PG[("PostgreSQL 18<br/>business tables<br/>pgboss schema")]
    SIM["Simulated providers<br/>payment, email, refund"]
    FX["FX rate<br/>simulated by default,<br/>Frankfurter opt-in"]

    B -->|"HTTP :3001"| WEB
    WEB -->|"/api proxy"| API
    API -->|"SQL and job inserts<br/>in one transaction"| PG
    WK -->|"fetch and settle jobs, SQL"| PG
    MIG -->|"Drizzle migrations,<br/>queues and schedules"| PG
    API -.->|"payment outcome"| SIM
    WK -.->|"email and refund calls"| SIM
    API -.-> FX
```

Four processes and one database. PostgreSQL is the only infrastructure service: it holds the
business data and, through [pg-boss](adr/0002-pg-boss-instead-of-redis.md), the job queue. That
puts a business change and the job it needs in the same transaction
([ADR 0003](adr/0003-transactional-job-enqueueing.md)).

| Component | Responsibility | Does not |
|---|---|---|
| **Web** (`apps/web`) | Storefront (catalogue, cart, checkout, payment page) and order management, in one React app. Shows only what the API returns | Calculate prices, statuses or allowed actions |
| **API** (`apps/api`) | HTTP endpoints. Validates requests, prices checkouts, and runs every customer-facing transaction: order creation, payment, refund requests, manual retries. Enqueues jobs in the same transaction | Consume jobs, call email or refund providers, migrate |
| **Worker** (`apps/worker`) | Expires orders, delivers emails, processes refunds, and runs the recovery sweeps | Serve HTTP, migrate |
| **migrate** (`apps/worker/src/migrate.ts`) | Applies Drizzle migrations, then creates or updates the pg-boss schema, queues and schedules. Runs before a release starts | Run at process startup |
| **PostgreSQL** | Business data, constraints, row locks, the database clock that decides deadlines, and the job queue | – |

Shared code lives in `packages/`: `domain` (pure business rules: money, VAT, coupons, FX),
`application` (use cases), `db` (schema, queries, Result-aware transactions), `queue` (queue
definitions, transactional `enqueue`), `providers` (simulated and live provider adapters),
`telemetry`, `errors` and `id`.

## Implemented, simulated and missing

| Part | Status | Notes |
|---|---|---|
| Catalogue, checkout preview, pricing (VAT, coupons, shipping, FX) | Implemented | Server-side, exact integer arithmetic ([ADR 0008](adr/0008-pricing-and-fx.md)) |
| Orders, payments, expiration, refunds, emails, order management | Implemented | Real transactions, queues, workers, retries and recovery |
| Job queue, scheduled jobs, background worker | Implemented | pg-boss in PostgreSQL; no simulation |
| Payment provider | **Simulated** | The request chooses `success` or `decline`. Synchronous, inside the payment transaction |
| Email provider | **Simulated** | Records each email in `email_deliveries`. Recipient tags select failures |
| Refund provider | **Simulated** | Always succeeds; tests inject failures |
| FX provider | Simulated by default | Frankfurter (live, no credentials) is opt-in with `FX_PROVIDER=frankfurter` |
| Customers and products | Seeded | Synthetic fixtures; their management is out of scope |
| Authentication, authorization, rate limiting, TLS, secrets, backups, alerting | **Not implemented** | Required before production ([production-readiness.md](production-readiness.md)) |

## Proposed production architecture

```mermaid
flowchart LR
    B["Browser"]
    CDN["CDN<br/>static web build"]
    LB["Load balancer and WAF<br/>TLS, rate limits"]
    IDP["Identity provider<br/>customer and staff sign-in"]

    subgraph platform["Container platform (autoscaled)"]
        API["API × N<br/>stateless"]
        WE["Worker group: orders<br/>order.expire, sweep"]
        WP["Worker group: providers<br/>notification.deliver, refund.process,<br/>recovery sweeps"]
        MIG["Migration job<br/>once per release"]
    end

    POOL["PgBouncer<br/>transaction pooling"]
    PG[("Managed PostgreSQL<br/>primary, standby, PITR backups")]
    PSP["Payment provider<br/>payments, refunds, webhooks"]
    ESP["Email provider"]
    FXP["FX rate provider"]
    OBS["OpenTelemetry collector<br/>traces, logs, metrics, alerts"]
    SEC["Secrets manager"]

    B --> CDN
    B -->|"/api"| LB --> API
    B -.-> IDP
    API --> POOL --> PG
    WE --> POOL
    WP --> POOL
    MIG --> PG
    API -->|"create payment"| PSP
    PSP -->|"webhooks"| LB
    WP -->|"refunds"| PSP
    WP --> ESP
    API --> FXP
    platform -.-> OBS
    SEC -.-> platform
```

What changes from the local setup, and why:

- **The same three images.** API, worker and web are already separate images; production runs
  more of them. Nothing in the code assumes a single instance.
- **Worker groups.** One worker codebase, deployed as separate groups per workload, so slow
  provider calls never delay order expiration. Today one worker process registers every
  handler; selecting handlers per deployment is a small configuration change
  ([production-readiness.md](production-readiness.md)).
- **Real providers** replace the simulated ones behind the existing interfaces. A real payment
  provider is asynchronous: the order needs an intermediate state, and a webhook endpoint confirms
  the payment in the same transaction the simulated payment uses today.
- **PgBouncer** keeps connection counts bounded as instances grow. pg-boss runs without
  LISTEN/NOTIFY, so transaction pooling works.
- **Redis or a message broker is still not needed.** The job volume of an orders module fits
  comfortably in PostgreSQL, and a separate broker would lose the transactional enqueue
  ([ADR 0002](adr/0002-pg-boss-instead-of-redis.md)).

## Data flow: checkout to confirmation email

```mermaid
sequenceDiagram
    participant C as Browser
    participant A as API
    participant D as PostgreSQL
    participant W as Worker
    participant E as Email provider

    C->>A: POST /checkout/preview
    A-->>C: breakdown and fingerprint (nothing stored)
    C->>A: POST /orders (Idempotency-Key, fingerprint)
    A->>D: order snapshot + order.expire job (one transaction)
    A-->>C: 201, deadline = database time + 10 min
    C->>A: POST /orders/:id/payments (Idempotency-Key)
    A->>D: locks, deadline check, stock, coupons, payment,<br/>counters, notification + delivery job (one transaction)
    A-->>C: 201 confirmed
    W->>D: claim the notification (lease)
    W->>E: send (outside any transaction, 10 s timeout)
    W->>D: settle as sent, retry later, or failed
    Note over W,D: At the deadline, order.expire expires the order<br/>only if it is still pending. Otherwise it does nothing.
```

Refunds follow the same pattern: the API accepts the request and enqueues `refund.process` in one
transaction (202). The worker calls the refund provider, then records the refund, marks the order
refunded and creates the refund email in one transaction.

## Database transactions

Every business effect is one transaction, and every job it needs is written inside it. An error
`Result` or a thrown error rolls back both.

| Transaction | Where | What commits together |
|---|---|---|
| Create order | API | Immutable snapshot (lines, discounts, VAT, totals), deadline, `order.expire` job |
| Pay order | API | Locks the order, customer, then products in id order. Checks the deadline against `clock_timestamp()` after the locks. Deducts stock, redeems coupons, records the payment, confirms the order, increments `completedOrdersCount`, creates the confirmation email and its job |
| Expire orders | Worker | Guarded `UPDATE` of overdue pending orders (skipping rows a payment holds) and the `abandonedOrdersCount` increments |
| Request refund | API | Window check, the pending refund request and its job |
| Complete refund | Worker | Refund record, order status `refunded`, refund email and its job |
| Manual retry | API | New execution generation for the failed row and a new job |

Provider calls never happen inside a transaction or while holding row locks. Concurrency is
handled by row locks and guarded state transitions, not by application-level locking, so it holds
across any number of API and worker instances. Pricing details are in
[ADR 0008](adr/0008-pricing-and-fx.md), payment and expiration in
[ADR 0009](adr/0009-orders-and-payments.md).

## Asynchronous workloads

| Queue | Trigger | Work | Retry policy |
|---|---|---|---|
| `order.expire` | Delayed job at each order's deadline | Expire the order if still pending | 5 retries on infrastructure errors; a stale job does nothing |
| `order.expire-overdue` | Every minute | Expire overdue orders whose job was lost or delayed, in batches of 100 | Next run |
| `notification.deliver` | Payment or refund success; manual resend | Render and send the email | 5 attempts per cycle, exponential backoff from 30 s with jitter; permanent failures are not retried |
| `refund.process` | Refund request; manual retry | Call the refund provider, then complete the refund | Same as emails |
| `notification.recover`, `refund.recover` | Every minute | Resend the job of any pending row, or row with a lapsed lease, that has no live job | Next run |

Completed and failed jobs of the business queues are kept for 30 days for inspection; sweep jobs
for a day. Failed notifications and refund requests are business records and are never deleted.

## Scaling the API and worker independently

- **API instances are stateless.** Idempotency records, locks and deadlines live in PostgreSQL, so
  any instance can serve any request, including the replay of a request another instance handled.
  Scale on request rate and latency.
- **Worker instances compete for jobs.** pg-boss fetches with `SKIP LOCKED`, so each job runs on one
  worker at a time. Notification and refund jobs are also unique per row and generation, and every
  handler is idempotent, so a duplicate does nothing. Scale on queue depth and job age.
- **Schedules** are registered once at migration time. pg-boss sends one job per occurrence however
  many workers run.
- **Connections** are the shared limit. Each process has bounded pools with a distinct
  `application_name`: the API uses up to 10 + 2 connections, a worker 5 + 4. Peak ≈
  `API × 12 + worker × 9`, which must stay below PostgreSQL's `max_connections`; beyond that, add
  PgBouncer.

## Failure recovery

| Failure | What happens | Recovery |
|---|---|---|
| A request fails mid-transaction | Nothing is committed, including jobs | The client retries |
| The response is lost after commit | The outcome is stored with its idempotency key | The web app retries with the same key; the API replays the stored response (`Idempotent-Replayed: true`) |
| The worker is down | Jobs wait in PostgreSQL. Payment is still refused from the deadline on, and reads already show `expired` | Jobs run when the worker returns; the sweep catches anything overdue |
| A worker dies during a provider call | The job stays active; the row's 60 s lease lapses | pg-boss expires the job after 120 s and retries it, taking over the lease. The attempt budget is kept |
| A job is lost | – | Recovery sweeps resend it within a minute |
| The email provider fails temporarily | The payment and order are unaffected | Automatic retries; after five attempts the email is `failed` and can be resent from order management |
| The refund provider fails | The order stays confirmed and paid | Automatic retries, then a manual retry of the same request with the same provider idempotency key |
| A payment races expiration, or two payments race | Row locks serialize them; the deadline is decided by the database clock after the locks | Exactly one outcome wins; the others get a 409 |
| PostgreSQL restarts | Requests fail with 503 `SERVICE_UNAVAILABLE`; nothing partial is written | Pools reconnect on demand. The smoke test restarts the database and checks data and processes recover |
| A process is stopped | API: stops accepting requests, closes its pool and exits, within 10 s. Worker: stops fetching and gives running jobs 30 s | A job cut off is retried after it expires |

## Operations

- **Startup:** each process validates its environment and exits listing invalid variables. The
  worker refuses to start if a queue is missing. No process creates or migrates schema.
- **Shutdown:** `SIGTERM`/`SIGINT` (and an IPC `"shutdown"` message on Windows). A second signal
  exits immediately. Compose gives the API 15 s and the worker 45 s before `SIGKILL`.
- **Migrations** are forward-only and safe to repeat. Provisioning updates an existing queue's
  options in place and keeps its jobs; jobs already queued keep the retention they were sent with.
  It refuses a queue whose policy differs, which pg-boss cannot change in place.
- **Observability:**
  - Structured JSON logs (Pino) with `service`, `trace_id` and `span_id`. Customer fields,
    credentials and job payloads are redacted.
  - OpenTelemetry spans for every request and job. The worker continues the trace of the request
    that enqueued the job, and every response carries `x-trace-id`.
  - Export is opt-in (`TRACE_EXPORTER=axiom`, or any OTLP endpoint through `AXIOM_TRACES_URL`).
    Exported spans drop query strings, cookies, bodies and non-allowlisted headers.
- **Containers** run as non-root on `node:22.24.0-bookworm-slim` (API, worker) and
  `nginx-unprivileged` (web) ([ADR 0005](adr/0005-operational-architecture.md)).
