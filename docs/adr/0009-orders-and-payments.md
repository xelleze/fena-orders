# ADR 0009: Orders, payments and expiration

- Status: accepted (Prompt 006)
- Date: 2026-12-11

## Context

Customers turn a confirmed checkout into an order, then pay for it within ten minutes. Payment and
expiration compete for the same order across API and worker processes. Retries must never
create a second order, charge twice, oversell or double-count statistics.

## Decision

### Order creation

- **Reconfirmation:** the client sends the preview's `fingerprint`. The server prices the order
  with the same code as the preview (`priceCheckout`). A different fingerprint is a 409
  `CHECKOUT_CHANGED`.
- **Outside the transaction:** pricing may call the FX provider, so it runs before the transaction.
- **Inside the transaction:** the order, its lines and per-line coupon discounts are inserted, and
  an `order.expire` job is enqueued for the deadline (`startAfter`, `singletonKey` = order id).
  - The deadline is `now() + 10 minutes` from the database clock.
- **No reservation:** stock and coupons are only checked again at payment.

### Payment

One transaction, which takes locks in a fixed order:

1. Lock the order (`FOR UPDATE`).
2. Lock the customer, which serializes redemptions and counter updates for that customer.
3. Lock the products in id order.
4. Read `clock_timestamp()` and judge the deadline. Every lock wait is over by then, so a payment
   that waited past the deadline is refused; `now()` would still be the transaction start.

Expiration also takes the order first and then the customer, so the two never deadlock.

- **Business rejections** return an error and record no attempt:
  - `ORDER_NOT_PAYABLE` and `ORDER_EXPIRED` (409);
  - `INSUFFICIENT_STOCK` (422);
  - `COUPON_ALREADY_REDEEMED` (409).
- **The simulated provider** answers inside the transaction.
  - A decline records a failed attempt and leaves the order pending.
  - Success records the attempt and then, atomically: deducts stock, redeems the coupons,
    confirms the order with `paid_at`, increments `completed_orders_count`, inserts a pending
    `order_confirmation` notification and enqueues its delivery job.
- **Database backstops:** the one-success-per-order index and the one-redemption-per-customer
  unique key.

### Expiration

- **One statement:** `expireDueOrders` uses a CTE.
  - It selects pending orders past `expires_at`, with `FOR UPDATE SKIP LOCKED`.
  - It sets them to `expired`.
  - It adds each customer's count to `abandoned_orders_count`.
  - Because the status guard is in the same statement, duplicate or stale jobs change nothing.
  - An order whose payment is in progress is skipped, and that transaction decides it.
- **Triggers:**
  - Each order's own delayed job.
  - A pg-boss cron schedule, `order.expire-overdue`, every minute, registered during queue
    provisioning. It recovers lost or delayed jobs in batches of `EXPIRATION_SWEEP_BATCH_SIZE` (default 100).
- **Reads:** a pending order past its deadline reads as `expired` before the worker persists it.

### Idempotency

- **Request:** `Idempotency-Key` is required on `POST /orders` and `POST /orders/:id/payments`.
  - Keys are unique per operation (`orders.create`, `orders.pay`).
  - The request hash is SHA-256 of the normalized request, as JSON with sorted keys. Creation
    hashes the normalized email, consolidated items, normalized coupon codes and fingerprint, so
    spelling differences that mean the same order replay. Payment hashes the order id and the
    effective simulation (`success` when omitted).
- **Claiming:** `runIdempotently` claims the key in the same transaction as the business writes,
  with `INSERT … ON CONFLICT DO NOTHING`. A concurrent request with the same key waits on the
  unique index, then replays the committed outcome.
- **Savepoint:** the business step runs inside a savepoint.
  - A business rejection rolls the savepoint back but stores the response, so retries get the
    same answer.
  - 5xx outcomes roll everything back and are not stored.
- **Replays** return the stored status and body with `Idempotent-Replayed: true`. A reused key with
  a different request is a 409 `IDEMPOTENCY_KEY_REUSED`.

### API process

The API now owns a pg-boss producer for enqueueing. It starts in the background after the server
listens, and again on first use if needed. Order creation answers 503 while it cannot start, and
the rest of the API keeps serving.

## Consequences

- **Real providers:** a real payment provider cannot be called inside the transaction. It needs an
  intermediate state, an external call made outside the locks with the provider's idempotency
  key, and reconciliation. The `PaymentProvider` interface is the extension point, not proof of
  readiness.
- **Lock contention:** the locks are short, but hot products serialize their payments.
- **Order reads** are not access-controlled: anyone with an order id can read the order.
- **Notifications:** the confirmation and its delivery job are created in the payment transaction;
  delivery is described in ADR 0010.
