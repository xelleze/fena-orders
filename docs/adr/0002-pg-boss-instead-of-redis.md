# ADR 0002: PostgreSQL-backed pg-boss instead of Redis

- Status: accepted
- Date: 2026-12-11

## Context

Orders need background work that must not depend on the customer's browser: payment expiry after
10 minutes, and confirmation emails that must not be lost or delay payment. The system may run
several API and worker instances.

## Decision

Use **pg-boss 12** on the existing PostgreSQL 18 database, consumed by an independent worker
process (`apps/worker`). No Redis or other broker.

## Rationale

- PostgreSQL is already the system of record, so jobs can be written in the **same transaction** as
  the state change that requires them (ADR 0003). With Redis + BullMQ this needs an outbox and a relay.
- pg-boss provides durable jobs, retries with backoff, delayed jobs (`startAfter`), cron schedules,
  dead-letter queues and multi-worker coordination (`SKIP LOCKED`) without new infrastructure.
- Our job volume is low; PostgreSQL throughput is not the constraint.

## Consequences

- Queue load shares the database with the application. Each process's connections are bounded
  (see "Scaling" in architecture.md) and pg-boss can be moved to its own database later.
- Polling adds latency of up to `pollingIntervalSeconds` (2s by default). LISTEN/NOTIFY is off,
  so pg-boss holds no session-pinned connection and stays compatible with transaction pooling.

## Job failure policy

Added after Prompt 001.1.

- **Payload envelope:** every job's data is `{ version, payload }`. `version` comes from the queue
  definition (`defineQueue({ name, version, payload, options })`). `enqueue` writes it, and the
  worker reads it with `readJobData`.
- **Terminal failures, never retried:**
  - data that is not a valid envelope;
  - a `version` other than the queue's current one;
  - a payload that fails the queue's schema;
  - a handler that throws `PermanentJobError`.
- **Retryable failures:** any other error a handler throws. It is retried according to the
  queue's `retryLimit`, `retryDelay` and `retryBackoff`. When retries run out, the job fails
  terminally.
- **Mechanism:** the worker uses pg-boss's own per-job settlement (`work(name, { perJobResults:
  true }, ...)`).
  - Terminal failures return `status: "deadletter"`, which bypasses the remaining retries.
  - Retryable failures return `status: "failed"`.
  - Successes return `status: "completed"`.
  - No queue has a dead letter queue configured, so a dead-lettered job simply ends in the
    `failed` state on its own queue. It is never marked completed.
- **What a failed job keeps:** its original `data` and an `output`. For rejections, the output is
  `reason` plus issue paths and codes. Validation messages are not stored, because they can quote
  personal data. The worker logs the same fields and marks the processing span as an error.
- **Retention:** failed jobs stay inspectable until the queue's `deleteAfterSeconds` has passed.
  Inspect them with `findJobs(queue, { id })` or the `pgboss.job` table. The business queues
  (`order.expire`, `notification.deliver`, `refund.process`) keep them for 30 days, the sweeps for
  a day and `diagnostic.ping` for an hour. pg-boss applies the same setting to completed jobs.
  Each job keeps the retention its queue had when it was sent, so a change applies to new jobs.

### Consequences

- **Deployment order:** a worker rejects payload versions it does not know. When a queue's
  version is raised, deploy workers that accept the new version before producers that send it.
  Otherwise jobs sent in between fail terminally.
- **Redrive is manual:** no dead letter queue or redrive tooling is configured. A queue that needs
  one can set `deadLetter` in its options, and the same `deadletter` status will route jobs there.
- **Batch size:** `perJobResults` settles each job individually, so `batchSize` can grow later
  without one job's failure failing the others.
