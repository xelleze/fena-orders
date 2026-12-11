# ADR 0003: Transactional job enqueueing

- Status: accepted
- Date: 2026-12-11

## Context

A job and the data change that requires it must commit or roll back together: for example a
successful payment and its confirmation email, or an order and its expiry job. Sharing a
connection pool is not enough: the job must be inserted on **the transaction's own connection**.

## Decision

- `enqueue(boss, tx, queue, data)` in `@orders/queue` sends through pg-boss's official Drizzle
  adapter, `fromDrizzle(tx, sql)`. The job insert runs through `tx.execute()`, on the transaction's
  connection. It uses only public APIs of both libraries.
- `inTransaction(db, fn)` in `@orders/db` commits only when `fn` resolves with an **ok Result**.
  An err Result or a thrown error rolls back every write, jobs included. A plain `db.transaction`
  would commit when the callback returns an err Result.
- Schema migration and queue creation are a **deployment step**: `bun run db:migrate` runs
  `apps/worker/src/migrate.ts`, which applies the Drizzle migrations and then provisions the queues
  (ADR 0005). Processes never migrate: producers (`role: "producer"`)
  start with migrations, maintenance and scheduling off; workers (`role: "worker"`) run maintenance
  and schedules. pg-boss coordinates maintenance across instances itself.
- Producers store the active trace context on each job (`propagateContext`), so the worker's
  processing span continues the producer's trace.
- **Only W3C Trace Context is stored:** each job keeps `traceparent` and, when present,
  `tracestate`.
  - pg-boss stores this in its own `trace_context` column, never in `data`.
  - The queue client sets pg-boss's propagator to `W3CTraceContextPropagator`. Without it, pg-boss
    would use the global propagator, which includes W3C Baggage.
  - Baggage is request-scoped and may carry customer identifiers, so it is not written to durable
    job rows and does not reach the worker.
- **Independent of export:** propagation works the same whether spans are exported
  (`TRACE_EXPORTER=axiom`) or not (`none`, the default). Spans are always recorded, so trace IDs
  exist without any credentials.

## Evidence

`tests/integration/transactional-enqueue.int.test.ts`, run against PostgreSQL 18 and pg-boss 12.41:

| Scenario | Result |
|---|---|
| Commit persists the row and the job | passes |
| A throw after enqueue rolls back both | passes |
| An uncommitted job is invisible to other connections, including pg-boss's own pool | passes |
| A failed enqueue (missing queue) rolls back the row | passes |
| An err Result after enqueue rolls back both | passes |
| **Control:** a plain `boss.send()` inside the same transaction survives its rollback | passes (1 job leaks) |

The control shows the tests can detect a non-atomic enqueue.

`tests/integration/trace-propagation.int.test.ts` checks trace propagation:

| Scenario | Result |
|---|---|
| A job enqueued in a transaction stores `traceparent` with the request's trace id, and its `tracestate` | passes |
| Baggage active at enqueue time appears neither in `trace_context` nor in `data` | passes |
| The worker's processing span continues the trace, keeps `tracestate` and has no baggage | passes |

## Alternatives considered

- **Reading the Drizzle transaction's internal `pg` client:** rejected; private API.
- **Transactional outbox and relay:** unnecessary while jobs live in the same database. It stays the
  fallback if jobs move to a separate broker.
