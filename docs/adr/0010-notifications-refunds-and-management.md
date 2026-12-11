# ADR 0010: Notifications, refunds and order management

- Status: accepted (Prompt 007, with the lead's corrections)
- Date: 2026-12-11

## Context

Confirmation emails and refunds talk to external providers. Provider calls cannot join a database
transaction, can time out, and can be repeated after a crash, so each must be idempotent and must
never decide financial state on its own. The schema from ADR 0006 already holds leases, attempt
counts and execution generations for this.

## Decision

### Atomic creation

- **Payment success:** the `order_confirmation` notification and its `notification.deliver` job are
  written in the payment transaction (ADR 0009).
- **Refund success:** the `refunds` record, `orders.status = refunded`, the `refund_confirmation`
  notification and its job are written in one transaction.
- Neither transaction calls a provider.

### Attempts and leases

Notifications and refund requests are processed the same way:

1. **Claim:** a guarded `UPDATE` sets `processing`, a new `lease_token`, a 60 s lease and
   `attempt_count + 1`. It succeeds only if the row is `pending`, or `processing` with a lapsed
   lease, has attempts left, and is in the job's `execution_generation`. A duplicate, stale or
   late job claims nothing and completes.
2. **Call** the provider outside any transaction, bounded by a 10 s timeout. A timeout or an
   unexpected error counts as a temporary failure.
3. **Settle:** the outcome is written only while the row still holds that `lease_token`.

The provider idempotency key is the row's id: the notification id for email, the refund request id
for refunds. Both queues use the pg-boss `exclusive` policy, with the singleton key
`<row id>:<generation>`, so at most one job per row and generation is queued, retrying or active.

### Retries and recovery

- **Policy:** five attempts per cycle for both workloads (NOT-06; approved for refunds).
  - pg-boss schedules retries with exponential backoff from 30 s, with jitter and a 15-minute cap.
  - The row's `attempt_count` is the authority. pg-boss allows more retries, which only absorb runs
    that failed before claiming, such as a database outage.
  - A permanent failure, or a temporary failure on the fifth attempt, settles the row as `failed`.
- **Crashed worker:** pg-boss expires the active job after 120 s and retries it. By then the 60 s
  lease has lapsed, so the retry takes the attempt over. If the dead attempt was the last one, the
  row is marked `failed` (`lease_expired`).
- **Recovery sweeps:** `notification.recover` and `refund.recover` run every minute, registered
  during provisioning. Each one:
  - reads up to 100 rows, oldest first, that are `pending` or `processing` with a lapsed lease;
  - resends their job for the current generation.

  The `exclusive` policy drops the resend while a job is still queued, retrying or active, so
  backoff is not cut short. The sweep changes neither `attempt_count` nor `execution_generation`:
  a recovered attempt continues the same budget, and an exhausted lapsed attempt becomes `failed`
  (`lease_expired`).
- **Manual retry:** only a `failed` notification or refund request can be retried. The retry:
  - keeps the row's id, and so the provider idempotency key;
  - increments `execution_generation` and resets `attempt_count`;
  - enqueues a job for the new generation in the same transaction.

  Jobs of earlier generations can no longer claim the row.

### Terminal failures and retention

| Workload | Terminal outcome | Business record | Job |
|---|---|---|---|
| Notification | permanent failure, five attempts used, or a lapsed final attempt | `failed` with `attempt_count` and `last_failure_code`; the order and payment are unchanged | `failed` (dead-lettered, not retried) |
| Refund | the same | request `failed` with `failure_code` and `completed_at`; the order stays `confirmed` and paid | `failed` (dead-lettered, not retried) |
| Order expiration | none; a stale job changes nothing | – | retried up to 5 times on infrastructure errors |

- **Business records:** failed notifications and refund requests are never deleted. A manual retry
  reuses the same row.
- **Jobs:** they are kept for inspection until the queue's `deleteAfterSeconds`, which is 30 days
  for expiration, delivery and refund jobs (ADR 0002).

### Email

- **Rendering:** subject, HTML and plain text come from the immutable order snapshot.
  - The order confirmation shows the lines and totals.
  - The refund confirmation shows the order reference, the refund reference, and the amount and
    currency.
  - HTML escapes all snapshot text.
- **Simulated provider:** it records each accepted email in `email_deliveries`, unique per
  notification. A repeated send returns the first delivery (`duplicate: true`), which survives
  worker restarts.
- **Test outcomes:** a tag in the recipient's local part selects the outcome, judged from the
  persisted attempt number, so it is deterministic across restarts:

  | Tag | Outcome |
  |---|---|
  | `+email-bounce` | permanent failure |
  | `+email-down` | always a temporary failure |
  | `+email-flaky` | temporary failure on attempts 1 and 2 |
  | `+email-timeout` | hangs on attempt 1 |

  Any other address succeeds.
- **Independence:** delivery writes only the notification row and `email_deliveries`. A failed
  email never changes an order, payment or refund.

### Refunds

- **Request:** `POST /orders/:id/refunds` requires an `Idempotency-Key`. In one transaction it:
  1. locks the order;
  2. requires `confirmed`;
  3. checks the window against `clock_timestamp()`;
  4. rejects a second request: 409 `REFUND_IN_PROGRESS` while one is active, 409
     `REFUND_RECOVERY_REQUIRED` once one has failed;
  5. inserts a `pending` request and enqueues `refund.process`.

  It returns 202.
- **Window:** inclusive. A refund is accepted while at most 30 × 24 hours have passed since
  `paid_at`, so a request at exactly 30 elapsed days is accepted.
- **Amount:** the refund is always the original payment's amount and currency. Foreign keys enforce
  this (ADR 0006).
- **Unchanged by a refund:** stock, coupon redemptions and customer counters.
- **Failure:** the request is `failed` with a `failure_code`, and the order stays confirmed and
  paid. No new, independent refund request is accepted for that payment.
- **Recovery:** `POST /orders/:id/refunds/:refundRequestId/retry` restarts the original request.
  - The provider sees the same idempotency key.
  - The window is not checked again, because it was met when the request was accepted. Recovery
    therefore works after the window has closed.
  - It returns 202. Any status other than `failed` is 409 `REFUND_NOT_RETRYABLE`.
- **Retries and timeout:** the notification policy applies: five attempts, exponential backoff from
  30 s, and a 10 s timeout.
- **Simulated refund provider:** it always succeeds, with a reference derived from the request id,
  so a repeated call is the same refund. Tests inject a scripted provider for temporary and
  permanent failures. Customers cannot choose the outcome (REF-07).

### Order management

- **List:** `GET /orders`. Each item has the status, payment status, latest refund
  status, customer name and email, currency, total, `createdAt` and `paidAt`.
  - **Order:** newest first. The cursor is the last UUIDv7 order id; the page size is 20 by
    default, 100 at most.
  - **`status`:** a pending order past its deadline counts as `expired`, as it reads.
  - **`search`:** an exact order id, or part of the customer's email or name, case-insensitive.
- **Details:** `GET /orders/:id` adds the following to the order snapshot:
  - `paymentStatus` and `refundedAt`;
  - the customer's live statistics;
  - the refund requests, the completed refund and `refundableUntil`;
  - the notifications;
  - `availableActions`: `pay` and `refund` for the order, and `retry` for a failed notification or
    refund request. These are computed with the same rules the actions enforce.
- **Notification retry:** `POST /orders/:id/notifications/:notificationId/retry` returns 202.

## Consequences

- **Sweep cost:** each sweep reads at most 100 rows a minute and depends on pg-boss's `exclusive`
  policy. pg-boss cannot change a queue's policy in place, so provisioning stops with an error if an
  existing queue has a different one.
- **Real providers** need their own idempotency keys, webhooks or reconciliation. They may also need
  an intermediate state for refunds whose result is unknown after a timeout. The interfaces are the
  extension points.
- **Order reads and management actions** are unauthenticated. This is acceptable only for the local
  demonstration.
