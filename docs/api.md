# API reference

The API serves routes at its root (http://localhost:3000). The web app reaches them as `/api/...`
on its own origin, and Vite or nginx strip the prefix. Conventions are in
[ADR 0007](adr/0007-api-conventions.md).

| Method and path                                        | Response                                                                                                                                                           |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /health`                                          | `{ "status": "ok" }`, or 503 when the database is unreachable                                                                                                      |
| `GET /products`                                        | `{ items, nextCursor }`. Query: `category` (`furniture`, `electronics`, `uncategorized`), `limit` (1–100, default 20), `cursor`, `currency` (`GBP` default, `EUR`) |
| `GET /products/:id`                                    | One product, in the same shape as the listing items. Query: `currency`                                                                                             |
| `POST /customers/identify`                             | `{ name, deliveryCountry, orderCurrency }` for body `{ "email": "…" }`                                                                                             |
| `POST /checkout/preview`                               | The full price breakdown and a fingerprint for body `{ "email", "items": [{ "productId", "quantity" }], "couponCodes"? }`                                          |
| `POST /orders`                                         | 201 and the order, for the preview body plus `"fingerprint"`. Requires `Idempotency-Key`                                                                           |
| `GET /orders`                                          | `{ items, nextCursor }`, newest first. Query: `status`, `search` (order id or reference, or part of customer email or name), `limit` (1–100, default 20), `cursor` |
| `GET /orders/:id`                                      | The order snapshot, payment attempts, refunds, notifications, customer statistics, `availableActions` and `serverTime`                                             |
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
  [ADR 0008](adr/0008-pricing-and-fx.md).
- **Orders:**
    - An order is created only if the fingerprint still matches; otherwise the result is 409
      `CHECKOUT_CHANGED`.
    - Payment is accepted until 10 minutes after creation.
    - A declined simulated payment is recorded (`paymentAttempt.status: "failed"`) and can be
      retried.
    - The worker expires unpaid orders and counts them as abandoned.
    - Repeating a request with the same `Idempotency-Key` replays the first response.
    - `GET /orders/:id` includes `serverTime`, the database time at which its status and actions
      were decided. The web app uses it to correct the browser's clock for the payment countdown.
- **Emails:** payment and refund success each create a confirmation that the worker sends
  asynchronously, with up to five attempts. A failed email never changes the order. The simulated
  provider stores sent emails in `email_deliveries`. A recipient tag selects a test outcome:
  `+email-bounce`, `+email-down`, `+email-flaky` or `+email-timeout`
  ([ADR 0010](adr/0010-notifications-refunds-and-management.md)).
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
