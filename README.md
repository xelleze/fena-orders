# orders

Order management module: an HTTP API, a background worker and a web app on one PostgreSQL
database.

## Status

The **infrastructure is implemented**:

- the process layout (API, worker, web, migrations);
- transactional pg-boss jobs and the job failure policy;
- logging and tracing;
- containers, CI and lifecycle tests.

The **relational schema is implemented**: fourteen business tables with declarative constraints,
migrations and synthetic seed data ([ADR 0006](docs/adr/0006-database-architecture.md)).

The **read-only APIs are implemented**: the product catalogue and customer identification
([ADR 0007](docs/adr/0007-api-conventions.md); see [API](#api)).

The **pricing engine is implemented**: exact price resolution in GBP and EUR, FX with a cached
simulated or live rate, coupons, shipping and VAT, exposed as a read-only checkout preview and as
catalogue display prices ([ADR 0008](docs/adr/0008-pricing-and-fx.md)).

The **order lifecycle is implemented**: order creation from a confirmed checkout, simulated
payment with stock deduction, coupon redemption and customer statistics, and expiration after ten
minutes ([ADR 0009](docs/adr/0009-orders-and-payments.md)).

The **notification, refund and order management backend is implemented**: asynchronous
confirmation emails through a simulated provider, full asynchronous refunds within 30 days,
retries, recovery and manual notification retry, and order listing and details with the actions
currently allowed ([ADR 0010](docs/adr/0010-notifications-refunds-and-management.md)).

The **web app is implemented**: a storefront (catalogue, cart, checkout, payment, confirmation)
and a separate order management area ([Web app](#web-app)).

## Requirements

| Tool                   | Version                                                          | Needed for                                       |
| ---------------------- | ---------------------------------------------------------------- | ------------------------------------------------ |
| Docker with Compose v2 | recent                                                           | PostgreSQL; the full container stack             |
| Node.js                | 22.12+ (`.node-version` pins 22.24.0, used by CI and the images) | Running the API, worker and tests                |
| Bun                    | 1.4.5 (`packageManager` in `package.json`)                       | Installing dependencies and running scripts only |

The API and worker run on **Node.js**, in development, tests and containers. Bun is never a runtime
([ADR 0001](docs/adr/0001-node-runtime-bun-tooling.md)). PostgreSQL 18 is the only infrastructure
service ([ADR 0005](docs/adr/0005-operational-architecture.md)).

## Running locally

### Hybrid: PostgreSQL in Docker, apps on the host

Use this for day-to-day development (hot reload).

```sh
bun install
cp apps/api/.env.example apps/api/.env
cp apps/worker/.env.example apps/worker/.env
cp apps/web/.env.example apps/web/.env
cp packages/db/.env.example packages/db/.env
docker compose up -d            # PostgreSQL only
bun run db:migrate              # Drizzle migrations, then pg-boss schema and queues
bun run db:seed                 # optional: synthetic customers, products and coupons
bun dev                         # API, worker and web with hot reload
```

### Full Docker Compose

Use this to run the production builds. No `.env` files or cloud credentials are needed.

```sh
docker compose --profile app up -d --build --wait
```

This builds the images and starts PostgreSQL. It then runs the one-off `migrate` container and
starts the API, worker and web only if the migration exits 0. `--wait` returns once everything is
healthy.

Useful commands:

```sh
docker compose --profile app run --rm migrate   # run migrations again, explicitly
docker compose --profile app run --rm migrate node dist/seed.mjs   # seed synthetic data
docker compose --profile app logs -f api worker
docker compose --profile app restart worker     # API and worker restart independently
docker compose --profile app down               # stop; data is kept in the postgres_data volume
docker compose --profile app down --volumes     # stop and delete the database
```

The `app` profile also applies to `down`, `ps` and `logs`. Without it, Compose only manages the
database.

### URLs and ports

| Service    | Hybrid                       | Full Compose                  | Notes                                        |
| ---------- | ---------------------------- | ----------------------------- | -------------------------------------------- |
| Web        | http://localhost:3001 (Vite) | http://localhost:3001 (nginx) | `/api/*` is proxied to the API in both modes |
| API        | http://localhost:3000        | http://localhost:3000         | See [API](#api)                              |
| PostgreSQL | localhost:5432               | localhost:5432                | user `dev`, password `dev`                   |
| Worker     | –                            | –                             | No HTTP port                                 |

Both modes use the same ports, so stop one before starting the other. In Compose they can be
changed with `WEB_PORT`, `API_PORT` and `POSTGRES_PORT`.

## Configuration

Each app validates its environment at startup and exits with a list of the invalid variables. In
hybrid mode the values come from each app's `.env`. Compose sets them itself.

| Variable                      | Used by                 | Default                          | Notes                                                                                  |
| ----------------------------- | ----------------------- | -------------------------------- | -------------------------------------------------------------------------------------- |
| `DATABASE_URL`                | API, worker, migrations | –                                | Required                                                                               |
| `DATABASE_POOL_MAX`           | API, worker             | API 10, worker 5                 | 1–100                                                                                  |
| `QUEUE_POOL_MAX`              | Worker                  | 4                                | 1–100                                                                                  |
| `EXPIRATION_SWEEP_BATCH_SIZE` | Worker                  | 100                              | 1–10000. Orders expired per statement by the overdue sweep                             |
| `CLIENT_URL`                  | API                     | –                                | Required. The web origin, used for CORS and the cross-origin write check               |
| `PORT`                        | API                     | 3000                             |                                                                                        |
| `LOG_LEVEL`                   | API, worker             | `info`                           | `fatal` … `trace`, `silent`                                                            |
| `TZ`                          | API, worker             | –                                | Must be `UTC`. The images set it                                                       |
| `NODE_ENV`                    | API, worker             | –                                | `development`, `production` or `test`. Does not control trace export                   |
| `TRACE_EXPORTER`              | API, worker             | `none`                           | `none` or `axiom`. Export is opt-in                                                    |
| `AXIOM_TOKEN`                 | API, worker             | –                                | Required only when `TRACE_EXPORTER=axiom`. Never logged                                |
| `AXIOM_TRACES_URL`            | API, worker             | `https://api.axiom.co/v1/traces` | Any OTLP/HTTP traces endpoint                                                          |
| `VITE_API_URL`                | Web build               | `/api`                           | Resolved against the page's origin                                                     |
| `FX_PROVIDER`                 | API                     | `simulated`                      | `simulated` (offline) or `frankfurter` (live, opt-in)                                  |
| `FX_SIMULATED_RATE`           | API                     | `1.15`                           | EUR per GBP for the simulated provider                                                 |
| `FRANKFURTER_BASE_URL`        | API                     | `https://api.frankfurter.dev`    | Only used with `FX_PROVIDER=frankfurter`                                               |
| `FX_FAILURE_COOLDOWN_SECONDS` | API                     | `60`                             | 0–3600. After a failed refresh, the provider is not called for this long. `0` disables |

**Compose-only variables:**

- `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`;
- `API_PORT`, `WEB_PORT`, `POSTGRES_PORT`;
- `API_DATABASE_POOL_MAX`, `WORKER_DATABASE_POOL_MAX`, `WORKER_QUEUE_POOL_MAX`;
- `LOG_LEVEL`, `NODE_ENV` (default `production`), `TRACE_EXPORTER` (default `none`),
  `AXIOM_TOKEN`, `AXIOM_TRACES_URL`.

Compose runs the production builds with `NODE_ENV=production` and no telemetry credentials.
Nothing is exported. To try export, run
`TRACE_EXPORTER=axiom AXIOM_TOKEN=… docker compose --profile app up -d`.

## Database and migrations

Migrations are an explicit deployment step, never run by the API or worker at startup.

| Command                                         | What it does                                                                                                                                  |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run db:migrate`                            | Applies the Drizzle migrations in `packages/db/migrations`, then creates or updates the pg-boss schema and every queue in `applicationQueues` |
| `docker compose --profile app run --rm migrate` | The same, from the worker image (`node dist/migrate.mjs`)                                                                                     |
| `bun run --cwd packages/db db:generate`         | Generates a migration from `packages/db/schema/`                                                                                              |

Running a migration again changes nothing. If it fails, it exits 1, and Compose does not start the
API, worker or web. The worker also refuses to start when one of its queues does not exist. Once a
migration has been applied anywhere, change the schema with a new migration, never by editing it.

**Seed data:**

- **Command:** `bun run db:seed` loads the synthetic fixtures in
  [packages/db/seed/seed-data/synthetic](packages/db/seed/seed-data/synthetic). They are invented
  development data, not records supplied by Fena.
- **Other data:** set `SEED_DATA_DIR` to a directory with the same `customers.json` and
  `products.json` shape to load it instead.
- **Validation first:** every record is checked before anything is written. Invalid records, email
  collisions and conflicting coupon definitions are listed, and the command exits 1 without writing.
- **Safe to repeat:** it only inserts missing rows, so it never resets inventory, customer counters,
  orders or financial records.

**Databases:**

- `orders_db` is the development database.
- Tests use `orders_test` on the same server, and never the development database.

## API

The API serves routes at its root. The web app reaches them as `/api/...` on its own origin, and
Vite or nginx strip the prefix.

| Method and path                                        | Response                                                                                                                                                           |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /health`                                          | `{ "status": "ok" }`, or 503 when the database is unreachable                                                                                                      |
| `GET /products`                                        | `{ items, nextCursor }`. Query: `category` (`furniture`, `electronics`, `uncategorized`), `limit` (1–100, default 20), `cursor`, `currency` (`GBP` default, `EUR`) |
| `GET /products/:id`                                    | One product, in the same shape as the listing items. Query: `currency`                                                                                             |
| `POST /customers/identify`                             | `{ name, deliveryCountry, orderCurrency }` for body `{ "email": "…" }`                                                                                             |
| `POST /checkout/preview`                               | The full price breakdown and a fingerprint for body `{ "email", "items": [{ "productId", "quantity" }], "couponCodes"? }`                                          |
| `POST /orders`                                         | 201 and the order, for the preview body plus `"fingerprint"`. Requires `Idempotency-Key`                                                                           |
| `GET /orders`                                          | `{ items, nextCursor }`, newest first. Query: `status`, `search` (order id, or part of the customer email or name), `limit` (1–100, default 20), `cursor`          |
| `GET /orders/:id`                                      | The order snapshot, payment attempts, refunds, notifications, customer statistics and `availableActions`                                                           |
| `POST /orders/:id/payments`                            | 201 with `{ paymentAttempt, order }`. Body `{ "simulate"?: "success" \| "decline" }`. Requires `Idempotency-Key`                                                   |
| `POST /orders/:id/refunds`                             | 202 with the pending refund request; the worker completes it. Requires `Idempotency-Key`                                                                           |
| `POST /orders/:id/refunds/:refundRequestId/retry`      | 202. Recovers a failed refund with its original request, even after the 30-day window                                                                              |
| `POST /orders/:id/notifications/:notificationId/retry` | 202. Restarts a failed notification                                                                                                                                |

```sh
curl "localhost:3000/products?category=furniture&limit=2"
curl "localhost:3000/products?limit=2&cursor=<nextCursor from the previous page>"
curl -H 'content-type: application/json' -d '{"email":"ava.thompson@example.com"}' localhost:3000/customers/identify
curl "localhost:3000/products?currency=EUR&limit=3"
curl -H 'content-type: application/json' \
  -d '{"email":"liam.obrien@example.ie","items":[{"productId":"syn-prd-003","quantity":2}],"couponCodes":["welcome10"]}' \
  localhost:3000/checkout/preview
curl -H 'content-type: application/json' -H 'idempotency-key: order-1' \
  -d '{"email":"liam.obrien@example.ie","items":[{"productId":"syn-prd-003","quantity":2}],"couponCodes":["welcome10"],"fingerprint":"<from the preview>"}' \
  localhost:3000/orders
curl -H 'content-type: application/json' -H 'idempotency-key: pay-1' -d '{}' localhost:3000/orders/<order id>/payments
curl -H 'content-type: application/json' -H 'idempotency-key: refund-1' -d '{}' localhost:3000/orders/<order id>/refunds
curl "localhost:3000/orders?status=refunded&search=liam"
```

- **Products:** prices are VAT-exclusive integer minor units, and `null` when not configured.
  `availableQuantity` never goes below zero.
- **Pagination:** follow `nextCursor` until it is `null`. Cursors are opaque.
- **Display prices:** each product has a `displayPrice` in the requested currency. It is either
  `available` (with conversion details when converted from the other currency) or `unavailable`
  (`no_price` or `fx_unavailable`). An FX outage never fails the catalogue.
- **Checkout preview:** prices a prospective order from server-side data only: the customer's
  country and currency, product prices, coupons, shipping and VAT. It writes nothing except the FX
  cache. The calculation order, rounding and fingerprint are in
  [ADR 0008](docs/adr/0008-pricing-and-fx.md).
- **Orders:**
    - An order is created only if the fingerprint still matches; otherwise the result is 409
      `CHECKOUT_CHANGED`.
    - Payment is accepted until 10 minutes after creation.
    - A declined simulated payment is recorded (`paymentAttempt.status: "failed"`) and can be
      retried.
    - The worker expires unpaid orders and counts them as abandoned.
    - Repeating a request with the same `Idempotency-Key` replays the first response.
- **Emails:** payment and refund success each create a confirmation that the worker sends
  asynchronously, with up to five attempts. A failed email never changes the order. The simulated
  provider stores sent emails in `email_deliveries`. A recipient tag selects a test outcome:
  `+email-bounce`, `+email-down`, `+email-flaky` or `+email-timeout`
  ([ADR 0010](docs/adr/0010-notifications-refunds-and-management.md)).
- **Refunds:** a paid order can be refunded in full up to 30 days after payment, inclusive. The
  order stays `confirmed` until the worker completes the refund. A failed refund is recovered by
  retrying the original request, never by a new one. Stock, coupons and customer counters are not
  restored.
- **Recovery:** sweeps every minute resend lost delivery and refund jobs. They keep each row's
  attempt budget and generation.
- **Coupons:** codes are 1–64 ASCII letters, digits, hyphens or underscores, matched
  case-insensitively. Anything else is a 422 `VALIDATION`. A coupon that would discount nothing
  is ignored with the reason `no_monetary_benefit` and is not applied.
- **FX:** by default a simulated rate (1 GBP = 1.15 EUR) is used, with no network access. Setting
  `FX_PROVIDER=frankfurter` uses Frankfurter's live rate, cached for 6 hours and accepted for up to
  7 days. After a failed refresh the provider is not called again for
  `FX_FAILURE_COOLDOWN_SECONDS` (default 60); an acceptable cached rate is still used. Live mode
  never falls back to the simulated rate. Products with an explicit price in the order currency
  never need a rate.
  `bun run --cwd apps/api fx:live-check` fetches the live rate once, outside the test suites, to
  check connectivity.
- **Errors:** every error is `{ "code", "message" }`:
    - 404 `NOT_FOUND`;
    - 422 `VALIDATION`;
    - 422 `PRODUCT_NOT_FOUND`, `INSUFFICIENT_STOCK`, `PRICE_UNAVAILABLE`,
      `COUPON_COMBINATION_REJECTED`, `ORDER_LIMIT_EXCEEDED` (checkout preview);
    - 409 `CHECKOUT_CHANGED`, `ORDER_NOT_PAYABLE`, `ORDER_EXPIRED`, `COUPON_ALREADY_REDEEMED`;
    - 409 `IDEMPOTENCY_KEY_REUSED`;
    - 409 `ORDER_NOT_REFUNDABLE`, `REFUND_WINDOW_CLOSED`, `REFUND_IN_PROGRESS`,
      `REFUND_RECOVERY_REQUIRED`, `REFUND_NOT_RETRYABLE`, `NOTIFICATION_NOT_RETRYABLE`;
    - 500 `INTERNAL`;
    - 503 `SERVICE_UNAVAILABLE`;
    - 503 `FX_UNAVAILABLE` (a conversion is needed and no acceptable rate exists).

    Each response carries `x-trace-id` for finding its trace.

- **Identification is not authentication.** Anyone who knows an email can see that customer's name,
  delivery country and order currency, and the endpoint has no rate limit. That is acceptable for
  this local demonstration with synthetic data only.

## Web app

Open http://localhost:3001 after `bun run db:seed`. Everything uses the synthetic seed data; the
checkout lists the demo customer emails and coupon codes.

| Path                 | Page                                                                                                            |
| -------------------- | --------------------------------------------------------------------------------------------------------------- |
| `/`                  | Catalogue: category filter, GBP/EUR display prices (excluding VAT), availability, "Load more" pagination        |
| `/cart`              | Cart with quantity controls. Kept in `localStorage` (`orders.cart`, versioned): product ids and quantities only |
| `/checkout`          | Identify by email, add coupons, see the backend's breakdown (discounts, shipping, VAT, total), place the order  |
| `/orders/:id`        | Payment with the deadline countdown and simulated success/decline, then confirmation, expiry or refund          |
| `/manage/orders`     | Order management: search, status filter, pagination                                                             |
| `/manage/orders/:id` | Snapshot, payment attempts, refund progress, emails, customer statistics and the actions the backend allows     |

**A short demonstration:**

1. Add the Oak Dining Table to the cart and check out as `ava.thompson@example.com` with `FURN15`,
   `WELCOME10` and an unknown code.
2. Place the order, simulate a declined payment, then a successful one.
3. Open the order in management, refund it, and watch the refund and its email complete.

**Behaviour:**

- **Server state:** TanStack Query. Order pages poll every 2 s while the worker has something to
  do, back off to 10 s after a minute, and stop when nothing is in progress. The payment page
  refetches when its countdown reaches zero; the backend's status decides whether the order expired.
- **Pricing:** every price, total, deadline, status and available action is shown as the API returns it.
  Nothing financial is updated optimistically. If the price changes between preview and order
  creation (`CHECKOUT_CHANGED`), the checkout shows the old and new totals and asks for a new
  confirmation.
- **Idempotency:** each intended order, payment or refund gets a new key. Transport failures and
  5xx responses are retried with the same key, automatically and when the user tries again, so
  the server replays instead of repeating. Buttons are disabled while a request is in flight.
- **Privacy:** the customer's email lives only in page memory for the checkout; it is never
  written to storage.

## Processes

| Process    | Entry                        | Responsibility                                                                         |
| ---------- | ---------------------------- | -------------------------------------------------------------------------------------- |
| API        | `apps/api`                   | HTTP API. Writes data and enqueues jobs in the same transaction. Runs no job consumers |
| Worker     | `apps/worker`                | Consumes pg-boss jobs. Runs queue maintenance and schedules. Scales independently      |
| Migrations | `apps/worker/src/migrate.ts` | Deployment step: Drizzle migrations, then pg-boss queues                               |
| Web        | `apps/web`                   | React app. Built to static files and served by nginx in containers                     |

**Shared packages:**

- `db`: Drizzle schema, connections, Result-aware transactions;
- `queue`: queue definitions, pg-boss clients, transactional `enqueue`;
- `telemetry`: Pino logging, OpenTelemetry export;
- `errors`: `AppError`, `Result`;
- `domain`: business rules and policy constants;
- `application`: use cases (checkout, orders, refunds, notifications);
- `providers`: simulated and live provider implementations.

Jobs are written in the same database transaction as the change that requires them
([ADR 0003](docs/adr/0003-transactional-job-enqueueing.md)):

```ts
const result = await inTransaction(db, async (tx) => {
    await tx.insert(payments).values(payment);
    await enqueue(boss, tx, confirmationEmailQueue, { orderId });
    return Result.ok(payment);
});
```

An err Result or a thrown error rolls back both.

## Startup and shutdown

- **Startup:**
    - Each process validates its environment, then connects.
    - The worker checks that its queues exist before polling.
    - Neither process creates or migrates schema.
- **Shutdown:** both processes stop on `SIGTERM` or `SIGINT`, and on an IPC `"shutdown"` message
  on Windows, which has no POSIX signals. A second signal kills the process immediately.

| Process | Order                                                                                                 | Bound                                               |
| ------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| API     | Stop accepting requests → close the database pool → flush spans → exit 0                              | Exits 1 after 10s                                   |
| Worker  | Stop fetching → let running jobs finish → close the pg-boss and database pools → flush spans → exit 0 | Running jobs get 30s. The process exits 1 after 35s |

A job cut off by the timeout is not lost. It stays active in PostgreSQL until it expires (15
minutes by default), then it is retried if it has retries left. Compose gives the containers 15s (API) and 45s (worker) before sending `SIGKILL`.

## Connections

Every pool has an explicit limit and a distinct `application_name`, so it can be traced in
`pg_stat_activity`. Pools open connections on demand and close idle ones after 10s.

| Process                        | Pool                                       | Variable            | Default | Used for                                                      |
| ------------------------------ | ------------------------------------------ | ------------------- | ------- | ------------------------------------------------------------- |
| API                            | `orders-api`                               | `DATABASE_POOL_MAX` | 10      | Queries and transactions, including transactional job inserts |
| API (when it gains a producer) | `orders-api:queue`                         | `QUEUE_POOL_MAX`    | 2       | Non-transactional pg-boss calls                               |
| Worker                         | `orders-worker`                            | `DATABASE_POOL_MAX` | 5       | Job handlers' queries                                         |
| Worker                         | `orders-worker:queue`                      | `QUEUE_POOL_MAX`    | 4       | Polling, settling jobs, maintenance                           |
| Migrations                     | `orders-migrator`, `orders-queue-migrator` | –                   | 1 each  | Deployment step only                                          |

Peak connections ≈ `API instances × (10 + 2) + worker instances × (5 + 4)`. This must stay below
PostgreSQL's `max_connections` (100 by default). For example, 3 API and 2 worker instances use up
to 54.

LISTEN/NOTIFY is off, so pg-boss holds no session-pinned connection. A transaction-mode pooler
such as PgBouncer can be added when instance counts grow.

## Testing

Tests run with Vitest on Node.js ([ADR 0004](docs/adr/0004-vitest-on-node.md)). The API's Eden
Treaty contract is checked at compile time by `bun run typecheck`
([apps/web/src/api/contract.check.ts](apps/web/src/api/contract.check.ts)).

```sh
bun run test                # unit tests, no database needed
docker compose up -d
bun run test:integration    # real PostgreSQL and pg-boss, and real OS processes
bun run test:smoke          # builds the images and checks the whole Compose stack (bash)
(cd tests && bunx playwright install chromium)   # once
bun run test:e2e            # Playwright, desktop and mobile Chromium, against the real stack
```

**End-to-end tests:** Playwright starts its own API (port 3200), worker and Vite server (3201) on a
fresh `orders_e2e_test` database (override with `E2E_DATABASE_URL`), seeded with the synthetic
products and per-project customers. They cover checkout with coupons, a declined then successful
payment, price reconfirmation, expiration, refunds and a failed email's manual resend. Expiry is
reached by moving the order's deadline in the database rather than waiting ten minutes.

**Integration tests:**

- **Database:** they use `orders_test` (override with `TEST_DATABASE_URL`). Global setup creates
  it if missing, applies migrations and provisions pg-boss. Cleanup helpers refuse any database
  whose name doesn't end in `_test`.
- **Processes:** they spawn the API, worker and migration as real Node.js processes to check
  startup, shutdown, connection release and restarts. On Linux and macOS they send `SIGTERM` and
  `SIGINT`. On Windows they can only use the IPC message, so signal handling is verified in CI and
  by the smoke test.

**Smoke test:** it runs in its own Compose project (`orders-smoke`, ports 55432/53000/53001) and
deletes only that project's volume, so it never touches your development data. It checks:

- a failed migration blocks startup;
- health, the frontend-to-API proxy and client-side routes;
- that the API and worker run on Node as non-root;
- repeated migrations;
- seeding from the worker image, twice, without resetting inventory;
- the catalogue and customer identification through the web origin's `/api` proxy;
- catalogue conversion and checkout preview offline, with the simulated rate cached;
- order creation and payment, the worker sending the confirmation email, and a completed refund;
- `SIGTERM`/`SIGINT` exits and connection release;
- data surviving a database restart.

**CI** ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs on Ubuntu for pull requests and
pushes to `main`:

- formatting, lint, typecheck, knip, sherif, build and unit tests;
- migrations and integration tests against a PostgreSQL 18 service;
- the Compose smoke test.

## Scripts

- `bun run lint` lints and applies safe fixes (oxlint). `bun run lint:check` fails on any warning
  (CI)
- `bun run fmt` formats (oxfmt). `bunx oxfmt --check` only checks
- `bun run typecheck` typechecks every workspace (turbo)
- `bun run build` builds the API, worker and web
- `bun run knip` finds unused files, exports and dependencies
- `bun run sherif` checks monorepo dependency consistency
- `bun run test`, `test:integration` and `test:smoke`: see Testing
- `bun run db:migrate` applies migrations and provisions queues
- `bun run db:seed` inserts missing synthetic seed records

## Observability

- **Tracing:**
    - OpenTelemetry runs in both processes.
    - Every API request gets a root span and an `x-trace-id` response header.
    - pg-boss creates a span for each job it sends or processes, and the worker's processing span
      continues the trace of the request that enqueued the job.
    - Jobs store W3C Trace Context only (`traceparent`, `tracestate`). Baggage is never written to a
      job (ADR 0003).
- **Failed jobs:** invalid payloads, unknown payload versions and `PermanentJobError` fail a job
  terminally without retries. Other errors are retried per the queue's policy. Failed jobs stay in
  `pgboss.job` for inspection until the queue's `deleteAfterSeconds` (ADR 0002).
- **Logging:**
    - Structured JSON through Pino (`@orders/telemetry`).
    - Each line carries `service` (`orders-api` or `orders-worker`) and, inside a span, `trace_id`
      and `span_id`.
    - Customer fields, credentials and job payloads are redacted.
    - Set the level with `LOG_LEVEL`.
- **Export:**
    - Spans are exported only with `TRACE_EXPORTER=axiom`, whatever `NODE_ENV` is. It sends
      OTLP/HTTP to [Axiom](https://axiom.co), or to `AXIOM_TRACES_URL`, and requires `AXIOM_TOKEN`.
    - By default (`TRACE_EXPORTER=none`) nothing is exported, locally and in Compose. Trace IDs
      and propagation still work.
    - Before export, spans are sanitized: query strings, cookies, bodies and non-allowlisted headers
      are dropped.

## Troubleshooting

| Symptom                                                                                         | Cause and fix                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every Vitest file fails with `Cannot read properties of undefined (reading 'config')` (Windows) | `node_modules` was installed from a shell whose working directory had a lowercase drive letter (`c:\…`), so Node loads Vitest twice. Reinstall from a `C:\…` working directory: `bun install --force` |
| `port is already allocated` / `EADDRINUSE`                                                      | Hybrid and Compose use the same ports. Stop the other mode, or set `API_PORT`/`WEB_PORT`/`POSTGRES_PORT`                                                                                              |
| `service "migrate" didn't complete successfully`                                                | Read `docker compose --profile app logs migrate`. The API, worker and web stay stopped until it succeeds                                                                                              |
| Worker exits with `Queues are not provisioned`                                                  | Run `bun run db:migrate` (or the `migrate` service) against the same database                                                                                                                         |
| API exits with `Invalid environment variables`                                                  | Copy the `.env.example` files (hybrid). With `TRACE_EXPORTER=axiom`, `AXIOM_TOKEN` is also required                                                                                                   |
| The shop says "We couldn't load the catalogue"                                                  | The API is down or `/api` is not proxied. Check `curl localhost:3001/api/health` and the API logs                                                                                                     |
| Code changes don't show up in Compose                                                           | The containers run built images. Use `up --build`                                                                                                                                                     |
| Integration tests can't connect                                                                 | Start PostgreSQL with `docker compose up -d`, or point `TEST_DATABASE_URL` at a database whose name ends in `_test`                                                                                   |
