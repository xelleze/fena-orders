# Fena Orders

The Orders module of an e-commerce platform. Customers browse products, place orders with
coupons, UK or Irish VAT and shipping, and pay through a simulated provider. Unpaid orders expire
after ten minutes, and paid orders get a confirmation email and can be refunded in full. Staff can
list, inspect and act on orders.

It is a Node.js and TypeScript API and worker, a React web app, and PostgreSQL. Payment, email and
refund providers are simulated. Everything else is real: transactions, queues, background workers,
retries and recovery.

![Checkout with coupons, shipping and VAT](docs/screenshots/checkout-desktop.png)

## Documentation

| Document                                                   | Contents                                                                                                        |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| [Architecture](docs/architecture.md)                       | Local and production diagrams, components, data flows, transactions, async workloads, scaling, failure recovery |
| [Business requirements](docs/business-requirements.md)     | Every business rule and assumption, with ids (`PAY-03`, `CPN-07`, …)                                            |
| [ADRs](docs/adr/)                                          | Technical decisions and their reasons, one per area                                                             |
| [API reference](docs/api.md)                               | Endpoints, examples and error codes                                                                             |
| [Production readiness](docs/production-readiness.md)       | What must change before real traffic, prioritized                                                               |
| [AI-assisted development](docs/ai-assisted-development.md) | How AI was used, with examples of its output being checked and corrected                                        |

## Assessment coverage

| Brief                   | Implementation                                                                                                                                                                                                                                                                    |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 7.1 Browse and order    | Catalogue in GBP or EUR with category filter and stock. Cart, then checkout by email: unknown emails are refused. Coupons are applied with feedback on ignored ones. GB 20% or IE 23% VAT by delivery country. The full breakdown is shown before ordering                        |
| 7.2 Payments and expiry | Simulated success or decline, with unlimited retries before the deadline. Each order expires ten minutes after creation through its own delayed job plus a sweep every minute, independent of the browser. Payment is refused from the deadline on, decided by the database clock |
| 7.3 Confirmation email  | Created in the payment transaction and sent asynchronously by the worker. Five attempts with backoff, then `failed` and resendable. A failed email never affects the order                                                                                                        |
| 7.4 Refunds             | Full refunds only, within 30 days of payment, processed asynchronously by the worker. A failed refund is retried with its original request                                                                                                                                        |
| 7.5 Order management    | `/manage/orders`: list with search, status filter and pagination. Details with order and payment status, attempts, refund, emails, customer statistics and the actions the backend allows                                                                                         |
| 5 Infrastructure        | API, worker and migrations are separate processes that scale independently. A PostgreSQL-backed job queue commits jobs in the same transaction as the change that needs them ([architecture](docs/architecture.md))                                                               |
| 8.2–8.7 Deliverables    | Setup and walkthrough below; [architecture](docs/architecture.md); [ADRs](docs/adr/) and [assumptions](docs/business-requirements.md); [tests](#tests); [production readiness](docs/production-readiness.md); [AI use](docs/ai-assisted-development.md)                           |

**Beyond the brief**, approved as extensions: multiple stacking coupons, FX conversion when a
product has no price in the order's currency, a flat shipping fee with free-shipping thresholds,
and refund confirmation emails.

## Prerequisites

| Tool                   | Version                               | Needed for                                                                                                           |
| ---------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Docker with Compose v2 | recent                                | PostgreSQL, or the whole stack                                                                                       |
| Node.js                | 22.12+ (`.node-version` pins 22.24.0) | Running the apps and tests on the host                                                                               |
| Bun                    | 1.4.5                                 | Installing dependencies and running scripts. Never a runtime ([ADR 0001](docs/adr/0001-node-runtime-bun-tooling.md)) |

No accounts, API keys or network services are needed. The default FX rate is simulated offline.

## Running it

### Quick start: everything in Docker

Needs only Docker. It builds the production images, migrates, and starts PostgreSQL, the API, the
worker and the web app:

```sh
docker compose --profile app up -d --build --wait
docker compose --profile app run --rm migrate node dist/seed.mjs   # synthetic seed data
```

Open http://localhost:3001. Stop with `docker compose --profile app down`, adding `--volumes` to
delete the database.

### Development: apps on the host, with hot reload

```sh
bun install
cp apps/api/.env.example apps/api/.env
cp apps/worker/.env.example apps/worker/.env
cp apps/web/.env.example apps/web/.env
cp packages/db/.env.example packages/db/.env
docker compose up -d     # PostgreSQL only
bun run db:migrate       # Drizzle migrations, then pg-boss queues and schedules
bun run db:seed          # synthetic customers, products and coupons
bun dev                  # API, worker and web
```

| Service    | URL                   | Notes                                            |
| ---------- | --------------------- | ------------------------------------------------ |
| Web        | http://localhost:3001 | `/api/*` is proxied to the API                   |
| API        | http://localhost:3000 | [API reference](docs/api.md)                     |
| PostgreSQL | localhost:5432        | user `dev`, password `dev`, database `orders_db` |

Both modes use the same ports, so run one at a time, or override `WEB_PORT`, `API_PORT` and
`POSTGRES_PORT` in Compose.

Migrations run only as this explicit step, never at process startup. They are forward-only and
safe to repeat, and they upgrade an existing database in place without touching its data or
queued jobs.

## Seed data

`db:seed` loads invented, clearly labelled fixtures from
[packages/db/seed/seed-data/synthetic](packages/db/seed/seed-data/synthetic), in the assessment's
customer and product shapes. No records were supplied by Fena. The seed validates everything
before writing, only inserts missing rows, and never resets stock, counters or orders. Point
`SEED_DATA_DIR` at another directory with `customers.json` and `products.json` to load real files.

| Customer email                           | Delivers to, pays in | Coupons and notes                                             |
| ---------------------------------------- | -------------------- | ------------------------------------------------------------- |
| `ava.thompson@example.com`               | GB, GBP              | `WELCOME10`, `FURN15`                                         |
| `liam.obrien@example.ie`                 | IE, EUR              | `WELCOME10`, `TECH20`                                         |
| `noah.walsh@example.com`                 | GB, EUR              | `LOYAL12` (12.5%), `SUMMER25` (expired)                       |
| `mia.byrne@example.ie`                   | IE, GBP              | none                                                          |
| `oliver.hughes+email-bounce@example.com` | GB, GBP              | Its emails bounce: a permanent failure                        |
| `erin.doyle+email-flaky@example.ie`      | IE, EUR              | Its emails fail twice, then are sent by the automatic retries |

Coupons are global: any customer may use any valid code once. The products cover both prices, a
single currency (converted at 1 GBP = 1.15 EUR), no price, zero price, out of stock, and
overselling allowed.

## Demonstration walkthrough

About ten minutes, at http://localhost:3001. The checkout lists the demo customers and coupons.

1. **Browse.** Switch the catalogue between GBP and EUR. Prices exclude VAT. A product priced in
   only one currency, such as the Noise-Cancelling Headphones, shows a converted price. Stock
   levels and out-of-stock products are marked.
2. **Check out.** Add the Oak Dining Table and the Noise-Cancelling Headphones, open the cart and
   check out as `ava.thompson@example.com`. Add `FURN15`, `WELCOME10` and `NOPE`. `FURN15` applies
   to the table only and `WELCOME10` to both lines, on what remains. `NOPE` is shown as not
   recognised. Shipping is free from £100 after discounts, and the total includes 20% VAT (£738.88).
   An unknown email is refused.
3. **Pay.** Place the order. The payment page counts down to the deadline. Simulate a declined
   payment (recorded, nothing charged), then a successful one.
4. **Confirmation email.** Open **Order management** and the order. The email goes from queued to sent
   within seconds, and the customer's completed count went up. Stock was deducted, and a new
   checkout with the same coupons reports them as already redeemed.
5. **Refund.** Refund the order. It stays confirmed and paid while the worker processes the
   refund, then becomes refunded and a refund email is sent.
6. **Email failures.** Order and pay as `oliver.hughes+email-bounce@example.com`. In management the
   email fails without retrying, while the order stays paid; **Resend email** starts a new cycle.
   As `erin.doyle+email-flaky@example.ie`, the email is queued again after each failure, with
   its attempt count and last error, and is sent on the third attempt, two to three minutes later.
7. **Expiry.** Place an order and leave it unpaid. After ten minutes it expires, with the browser
   closed or open, and the customer's abandoned count goes up. To see it sooner, bring the deadline
   forward:

    ```sh
    docker compose exec db psql -U dev -d orders_db -c "UPDATE orders SET expires_at = now(), created_at = now() - interval '10 minutes' WHERE status = 'pending_payment'"
    ```

8. **Concurrency** is exercised by the automated tests rather than by hand: the last unit of stock
   sold exactly once, a payment racing expiration, and a coupon redeemed once across simultaneous
   orders.

| Catalogue (mobile)                                             | Payment                                                              | Order management                                                          |
| -------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| ![Catalogue on a phone](docs/screenshots/catalogue-mobile.png) | ![Payment page with countdown](docs/screenshots/payment-desktop.png) | ![Order details in management](docs/screenshots/manage-order-desktop.png) |

## Tests

```sh
bun run test               # unit: pricing, money, coupons, FX, payloads (no database)
docker compose up -d       # PostgreSQL for the next three
bun run test:integration   # real PostgreSQL and pg-boss, and the API, worker and migration as real processes
(cd tests && bunx playwright install chromium)   # once
bun run test:e2e           # Playwright on Desktop Chrome and a Pixel 7, against its own API, worker and web
bun run test:smoke         # builds the images and checks the whole Compose stack (bash)
```

The tests target the scenarios where mistakes cost money or trust, not a coverage figure:

- **Money:** VAT, half-up rounding, stacked coupons, shipping thresholds, FX conversion, cache and
  outage, and price snapshots that later changes cannot alter.
- **Concurrency**, on real PostgreSQL: simultaneous purchases of the last unit, a payment racing
  expiration (including a lock wait across the deadline), simultaneous coupon redemption, and a
  double payment.
- **Idempotency:** replay of the same key, conflicting reuse, and concurrent requests with one key.
- **Jobs:** job and business change commit or roll back together, jobs survive restarts, sweeps
  recover lost jobs, duplicate jobs do nothing, and retries, timeouts, permanent failures and
  manual retries behave as specified.
- **Operations:** migrations on fresh and existing databases, startup validation, graceful
  shutdown, and connection release.
- **Journeys** in the browser, on desktop and mobile: checkout with coupons, decline then success,
  price reconfirmation, expiry (also with a wrong browser clock), refund, failed refund recovery,
  and email resend.

Integration tests use `orders_test` and Playwright uses `orders_e2e_test`; neither touches the
development database. The smoke test runs in its own Compose project and ports.

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs all of these on Ubuntu, together
with formatting, lint, typecheck, knip and sherif.

## Key decisions and assumptions

- **PostgreSQL is the only infrastructure.** pg-boss keeps jobs in the same database, so an order
  and its expiry job, or a payment and its email, commit together. There is no Redis or broker
  ([ADR 0002](docs/adr/0002-pg-boss-instead-of-redis.md),
  [ADR 0003](docs/adr/0003-transactional-job-enqueueing.md)).
- **API and worker are separate processes** with their own pools and scaling. The API never
  consumes jobs; the worker never serves HTTP ([architecture](docs/architecture.md)).
- **The database decides.** Deadlines, refund windows and races are settled by row locks and the
  database clock, not by any single process
  ([ADR 0009](docs/adr/0009-orders-and-payments.md)).
- **Money is exact:** integer minor units, basis points and decimal FX rates, rounded half-up once
  per step ([ADR 0008](docs/adr/0008-pricing-and-fx.md)).
- **Orders are immutable snapshots.** Prices, coupons, VAT and FX are frozen at creation.
- **Business assumptions**, all in [business-requirements.md](docs/business-requirements.md):
    - The delivery country decides VAT, and the customer's stored currency is the order currency.
    - Coupons are global codes, each usable once per customer, and stack in a fixed order.
    - Stock is checked at order creation and deducted at payment. Nothing is reserved in between.
    - Refunds are full, within 30 days of payment, and restore neither stock nor coupons.
    - Customer statistics count successful payments and expired orders.
- **The identifying email is not authentication.** Order management and order reads are open, for
  this local demonstration with synthetic data only.

**Known limitations:** simulated payment, email and refund providers; no authentication or
authorization; standard VAT rates only; no inventory reservation; GitHub Actions has not been run
for this submission. The full list, prioritized, is in
[production readiness](docs/production-readiness.md).

## Configuration

Each app validates its environment at startup and exits listing invalid variables. Hybrid mode
reads each app's `.env`; Compose sets everything itself.

| Variable                      | Used by                 | Default                          | Notes                                                                       |
| ----------------------------- | ----------------------- | -------------------------------- | --------------------------------------------------------------------------- |
| `DATABASE_URL`                | API, worker, migrations | –                                | Required                                                                    |
| `DATABASE_POOL_MAX`           | API, worker             | API 10, worker 5                 | 1–100                                                                       |
| `QUEUE_POOL_MAX`              | Worker                  | 4                                | 1–100. The API's queue pool is fixed at 2                                   |
| `EXPIRATION_SWEEP_BATCH_SIZE` | Worker                  | 100                              | 1–10000                                                                     |
| `CLIENT_URL`                  | API                     | –                                | Required. The web origin, for CORS and the cross-origin write check         |
| `PORT`                        | API                     | 3000                             |                                                                             |
| `LOG_LEVEL`                   | API, worker             | `info`                           | `fatal` … `trace`, `silent`                                                 |
| `TZ`                          | API, worker             | –                                | Must be `UTC`. The images set it                                            |
| `NODE_ENV`                    | API, worker             | –                                | `development`, `production` or `test`. Does not control trace export        |
| `TRACE_EXPORTER`              | API, worker             | `none`                           | `none` or `axiom` (opt-in OTLP export)                                      |
| `AXIOM_TOKEN`                 | API, worker             | –                                | Required only with `TRACE_EXPORTER=axiom`. Never logged                     |
| `AXIOM_TRACES_URL`            | API, worker             | `https://api.axiom.co/v1/traces` | Any OTLP/HTTP traces endpoint                                               |
| `VITE_API_URL`                | Web build               | `/api`                           | Resolved against the page's origin                                          |
| `FX_PROVIDER`                 | API                     | `simulated`                      | `simulated` (offline, 1.15) or `frankfurter` (live, opt-in, no credentials) |
| `FX_SIMULATED_RATE`           | API                     | `1.15`                           | EUR per GBP                                                                 |
| `FRANKFURTER_BASE_URL`        | API                     | `https://api.frankfurter.dev`    |                                                                             |
| `FX_FAILURE_COOLDOWN_SECONDS` | API                     | `60`                             | 0–3600                                                                      |

Compose also reads `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `API_PORT`, `WEB_PORT`,
`POSTGRES_PORT`, `API_DATABASE_POOL_MAX`, `WORKER_DATABASE_POOL_MAX` and
`WORKER_QUEUE_POOL_MAX`. It runs the images with `NODE_ENV=production` and exports nothing.

## Scripts

| Command                                 | What it does                                              |
| --------------------------------------- | --------------------------------------------------------- |
| `bun run lint` / `lint:check`           | oxlint with safe fixes / failing on any warning           |
| `bun run fmt` / `bunx oxfmt --check`    | Format / check formatting                                 |
| `bun run typecheck`                     | Every workspace, including the web app's API contract     |
| `bun run build`                         | API, worker and web                                       |
| `bun run knip`, `bun run sherif`        | Unused code and dependencies; monorepo consistency        |
| `bun run db:migrate`, `bun run db:seed` | Migrate and provision queues; insert missing seed records |
| `bun run --cwd packages/db db:generate` | Generate a migration from `packages/db/schema/`           |
| `bun run --cwd apps/api fx:live-check`  | Fetch the live FX rate once, to check connectivity        |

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
