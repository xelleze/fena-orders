# ADR 0005: Operational architecture

- Status: accepted
- Date: 2026-12-11

## Context

The module must run the same way for a reviewer on a laptop, in CI and in a container platform. It
has three long-running processes (API, worker, web), one database, and migrations that must finish
before any process serves traffic. Signal handling has to be verified on Linux, which the Windows
development machine cannot do.

## Decision

### Infrastructure

PostgreSQL 18 is the only infrastructure service. Jobs live in it through pg-boss (ADR 0002). There
is no Redis, broker, reverse proxy service or monitoring stack. Trace export is optional and opt-in
with `TRACE_EXPORTER=axiom`, independent of `NODE_ENV` (architecture.md, Operations).

### Two ways to run locally

- **Hybrid:**
  - `docker compose up -d` starts only PostgreSQL.
  - The apps run on the host with `tsx` and Vite for hot reload.
- **Full Compose:**
  - `docker compose --profile app up -d --build --wait` runs the production builds.
  - The application services sit behind the `app` profile, so hybrid mode keeps working unchanged.
  - The full stack needs no `.env` files or credentials.

### Images

One multi-stage `Dockerfile`:

- **Toolchain:**
  - Builds use `node:22.24.0-bookworm-slim` with the Bun binary copied in.
  - Installs use `bun install --frozen-lockfile`.
  - The build is the normal `bun run build` (Turborepo, with typecheck), with no image-specific
    build path.
- **API and worker:**
  - Runtime images are `node:22.24.0-bookworm-slim` with only the production dependencies of that
    app (`bun install --production --filter`).
  - Each runs its `tsdown` bundle as PID 1 with `node`, as the unprivileged `node` user.
  - Bun is not present at runtime.
- **Web:**
  - Static files are served by `nginx-unprivileged` (non-root, port 8080), with a client-route
    fallback to `index.html`.
  - `/api/*` is proxied to the API, so the browser calls its own origin.
  - The upstream is resolved through Docker's DNS on each request, so the API can be restarted or
    recreated without restarting the web container.
- **What images contain:** `.dockerignore` excludes `node_modules`, build output, `.env` files and
  Git metadata, so no local secrets reach an image.

### Explicit migrations

- **One entry point.** `apps/worker/src/migrate.ts` applies the Drizzle migrations with the
  `drizzle-orm` migrator, then provisions the pg-boss schema and queues. It is the same code
  everywhere:
  - `bun run db:migrate` on the host;
  - `node dist/migrate.mjs` in the one-off `migrate` container;
  - the CI migration step.
- **Bundle:** the worker bundle carries the SQL files in `dist/migrations`.
- **Ordering in Compose:**
  - The API and worker depend on `migrate` with `service_completed_successfully`.
  - A failed migration keeps them stopped. Nothing waits on fixed delays: only health checks
    and exit codes.
- **Processes never migrate.** The worker checks that its queues exist at startup and refuses to
  start otherwise.

### Independent processes and shutdown

- **Independence:** the API and worker are separate containers with their own pools, restart
  policies and stop grace periods.
- **API shutdown:** on `SIGTERM`/`SIGINT` the API stops its HTTP server, closes its pool and
  flushes spans. A 10s deadline exits 1 if that hangs.
- **Worker shutdown:**
  - The worker stops fetching and gives running jobs 30s.
  - It then closes both pools and flushes spans, and exits 1 after 35s.
- **Compose grace periods:** 15s for the API and 45s for the worker, longer than these deadlines.
- **Running jobs are durable:** a job cut off by a timeout stays in PostgreSQL and is retried after
  it expires.

### Connection ownership and scaling

- **Per-process pools:** each process owns explicitly bounded pools named by `application_name`
  (architecture.md, Scaling). Pool sizes are configurable per service in Compose.
- **Scaling:**
  - Scaling multiplies them: peak ≈ `API × 12 + worker × 9`, against `max_connections` (100).
  - LISTEN/NOTIFY is off, so a transaction-mode PgBouncer can be added in front of PostgreSQL
    when instance counts outgrow that budget.

### Automated Linux quality gates

GitHub Actions on Ubuntu runs on pull requests and pushes to `main`. It has two jobs, and any
failing step fails the run:

1. **Quality:**
   - frozen install, `oxfmt --check`, `oxlint --deny-warnings`, typecheck, knip, sherif, build;
   - unit tests;
   - `db:migrate`, then the integration suite against a PostgreSQL 18 service.

   The integration suite includes real OS process tests for the API, worker and migrations,
   including `SIGTERM` and `SIGINT`.
2. **Containers:**
   - `docker compose config`;
   - `tests/smoke/compose-smoke.sh`, which builds the images and checks the whole stack: failed
     migration gating, health, the web-to-API proxy, the Node runtime and non-root user,
     repeatable migrations, signal handling and connection release in containers, and data
     persistence.

## Consequences

- **Single migration runner:** `db:migrate` uses the `drizzle-orm` migrator, not the `drizzle-kit
  migrate` CLI. Both use the same files and journal table, and `drizzle-kit generate` produces
  migrations.
- **Images:**
  - The API and worker images are about 300 MB. Most of that is the Node base image and production
    `node_modules`. The web image is about 55 MB.
  - A distroless or Alpine runtime could shrink them, at the cost of debuggability or a second
    libc for native packages.
- **Compose ports:** Compose and hybrid mode use the same default ports, so only one runs at a
  time unless the ports are overridden.
- **Trace export:**
  - Export is a deployment choice, not a build mode.
  - Compose runs the images with `NODE_ENV=production` and `TRACE_EXPORTER=none`, so the production
    build is exercised without credentials.
  - `TRACE_EXPORTER=axiom` requires `AXIOM_TOKEN`; without it, startup fails and names the variable,
    never its value.
  - `AXIOM_TRACES_URL` points the OTLP/HTTP exporter at any compatible endpoint. Axiom is one
    destination, not a dependency.
  - Spans are always recorded for trace IDs and W3C propagation, which carries no Baggage.
  - Tests cover both modes against a local receiver, never the real service.
- **Windows:** POSIX signals cannot be tested on the Windows development machine. Its integration
  run uses the IPC shutdown path, and Linux signal behaviour is covered by CI, by the smoke test
  and by running the suite in a Linux container.
