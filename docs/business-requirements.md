# Business requirements and assumptions

The business rules the Orders module implements, including the assumptions made where the
assessment brief is silent. Each rule has an id that code, tests and ADRs refer to. How the rules
are implemented is in the [ADRs](adr/) and the [API reference](api.md).

## 1. Scope

**Required by the brief:** product browsing, order creation for existing customers, eligible
coupons, UK and Ireland VAT, simulated payment, automatic expiration after ten minutes,
asynchronous confirmation emails, full refunds, and order management.

**Extensions:** GBP/EUR conversion when a product has no price in the order's currency, a flat
shipping fee with free-shipping thresholds, global stackable coupons, asynchronous refund
processing, and refund confirmation emails.

**Out of scope:** customer registration, authentication and authorization, customer and product
management, real payment, email and FX integrations, and deployment. Payment, email and refund
providers are simulated; everything else (transactions, queues, workers, retries and recovery) is
real.

## 2. Customers

- **CUS-01:** The catalogue and cart are anonymous. The customer is identified by email at
  checkout, and an order cannot be created for an unknown email.
- **CUS-02:** Emails are trimmed and compared case-insensitively. Plus aliases and dots are not
  normalized. Normalized emails are unique.
- **CUS-03:** The customer's stored delivery country (GB or IE) and order currency (GBP or EUR)
  decide VAT and the order currency. They are independent, so all four combinations exist, and
  the client can never supply them.
- **CUS-04:** Identification returns only the name, delivery country and currency, with
  `Cache-Control: no-store`. The email travels in the request body, never the URL. No session or
  token is issued. Identification is not authentication: it confirms whether an email exists.
- **CUS-05:** The storefront and order management are separate areas of one web app. Order
  management is unauthenticated, for the local demonstration with synthetic data only.

## 3. Pricing, VAT, FX and shipping

- **PRI-01:** The catalogue shows VAT-exclusive prices in GBP (default) or EUR. At checkout the
  customer's currency applies.
- **PRI-02:** A product's explicit price in the order currency is used, including zero. Otherwise
  its price in the other currency is converted with the single canonical GBP→EUR rate, in either
  direction, and the unit price is rounded before multiplying by the quantity. A product with
  neither price cannot be ordered. The source price, rate and provider are kept on the order line.
- **PRI-03:** FX: a simulated rate (1 GBP = 1.15 EUR, offline) is the default. The live
  Frankfurter rate is used only when configured, and never falls back to the simulated one. A
  rate is refreshed six hours after retrieval; an observation is acceptable for up to seven UTC
  calendar days and never if dated in the future. After a failed refresh an acceptable cached
  rate is used, otherwise conversion fails with `FX_UNAVAILABLE`, and the provider is skipped for
  a short cooldown. Rates are exact decimals of up to 64 significant digits.
- **PRI-04:** VAT is decided by the delivery country, not the currency: GB 20%, IE 23% (standard
  rates only). It is applied to each discounted line and to shipping, each rounded half-up.
- **PRI-05:** Money is integer minor units and rates are basis points, with exact arithmetic and
  one rounding rule, half-up. The payable total is at most 10,000,000 minor units.
- **PRI-06:** Shipping is a flat fee per order, excluding VAT:

    | Delivery country | GBP order  | EUR order  |
    | ---------------- | ---------- | ---------- |
    | GB               | £4.99      | €5.99      |
    | IE               | £6.99      | €7.99      |
    | Free from        | £100.00    | €120.00    |

    The threshold applies to the discounted subtotal before VAT, inclusive. Shipping is never
    discounted, carries VAT, and is included in a full refund.

- **PRI-07:** Duplicate products in a request are merged. An order has at most 100 units of a
  product, 50 products, 1,000 units and 5 coupon codes. Empty orders, non-positive or fractional
  quantities, unknown products and insufficient stock (unless the product allows overselling) are
  rejected as a whole; nothing is silently dropped or reduced.
- **PRI-08:** The checkout preview prices an order without storing anything, and returns a
  fingerprint of the calculation. Order creation recalculates with the same code and refuses the
  order with `CHECKOUT_CHANGED` if the fingerprint differs, so the customer confirms the new price.
- **PRI-09:** An order snapshots everything it was priced with: customer, country, currency, VAT
  rate, lines, conversion, coupons and every amount. Later product, coupon, FX or VAT changes never
  reprice it. Payments and refunds use the stored total and currency.
- **PRI-10:** There are no other taxes, duties or surcharges.

## 4. Coupons

- **CPN-01:** Coupons are global codes, and each customer may redeem a given coupon once. The
  supplied customer-attached coupons map into this model: identical definitions merge, and
  conflicting definitions are reported rather than resolved.
- **CPN-02:** Codes are 1–64 characters from `A–Z a–z 0–9 _ -`, matched case-insensitively. The
  input is validated before it is upper-cased, so Unicode case mappings cannot make an invalid
  code valid.
- **CPN-03:** A coupon applies when it exists, has not expired, has a rate of 1–9,999 basis
  points, has not been redeemed by this customer, and matches at least one line. A coupon without
  a category matches every line; otherwise the category must match exactly.
- **CPN-04:** Coupons stack in ascending code order, each on the amount the previous one left, each
  rounded half-up per line, before VAT.
- **CPN-05:** Codes that do not apply are reported with a reason, in this precedence: `unknown`,
  `expired`, `invalid_rate`, `already_redeemed`, `no_matching_products`, `no_monetary_benefit`. A
  coupon that saves nothing in total is ignored and never redeemed.
- **CPN-06:** A combination that reduces a positive-priced line to zero is rejected. Zero-priced
  products are valid.
- **CPN-07:** Coupons are redeemed only by a successful payment, in its transaction. Nothing is
  reserved: failed payments and expiry consume nothing, and concurrent orders cannot redeem the
  same coupon twice. A coupon the customer has redeemed since ordering is grounds to reject
  payment; a coupon that has expired since ordering is honoured until the order's deadline.
- **CPN-08:** Refunds do not restore redemptions.

## 5. Inventory

- **INV-01:** Carts and unpaid orders reserve no stock.
- **INV-02:** Stock is checked when the order is created and again at payment. If it has run out,
  the payment is rejected and the order stays payable until its deadline.
- **INV-03:** A successful payment deducts every line's quantity atomically. Stock may go negative
  only for products that allow overselling; customers never see less than zero.
- **INV-04:** Failed payments, expiry and refunds do not change stock.

## 6. Orders and payments

| Order status      | Payment status | Meaning                                                 |
| ----------------- | -------------- | ------------------------------------------------------- |
| `pending_payment` | `pending`      | Awaiting payment                                        |
| `confirmed`       | `paid`         | Paid, including while a refund is pending or processing |
| `expired`         | `expired`      | The deadline passed without payment                     |
| `refunded`        | `refunded`     | Fully refunded                                          |

- **PAY-01:** Creating an order stores its snapshot with a deadline of the database's creation time
  plus ten minutes, and schedules its expiration job in the same transaction.
- **PAY-02:** Only a pending order can be confirmed or expire, and only a confirmed order can be
  refunded. There is no cancellation, reopening or second payment.
- **PAY-03:** Payment is refused from the deadline on, judged by the database clock once every lock
  is held, even if the worker has not run yet. Reads show the order as expired from the same moment.
- **PAY-04:** A successful payment, in one transaction, rechecks stock and coupons, deducts stock,
  redeems coupons, records the payment, confirms the order, increments the customer's completed
  count, and creates the confirmation email and its job. No provider call happens inside it.
- **PAY-05:** A declined simulated payment is recorded as a failed attempt and leaves the order
  payable, with unlimited retries until the deadline. Business rejections (expired, insufficient
  stock, coupon already redeemed) record no attempt and change nothing.
- **PAY-06:** Each order expires through its own delayed job, and a sweep every minute catches any
  job that was lost or delayed. Expiring is guarded so it happens once, skips an order whose payment
  is in progress, and counts the order as abandoned once.
- **PAY-07:** Order creation, payment and refund requests require an `Idempotency-Key`. The same
  key with the same request replays the first response, including a business rejection; with a
  different request it is a 409 conflict. Server errors are not stored, so they can be retried.
- **PAY-08:** Anyone with an order id can read the order. This is acceptable only for the local
  demonstration.

## 7. Refunds

- **REF-01:** A confirmed order can be refunded in full while at most 30 × 24 hours have passed
  since payment (inclusive), judged by the database clock when the request is accepted, not when
  the worker processes it.
- **REF-02:** The refund is always the original payment's full amount and currency, including VAT
  and shipping. There are no partial refunds or client-supplied amounts.
- **REF-03:** The request and its processing job are stored together, and the API answers 202. The
  order stays confirmed and paid until the refund succeeds; the refund has its own status
  (`pending`, `processing`, `succeeded`, `failed`).
- **REF-04:** A payment has at most one active refund request and at most one refund. A second
  request is refused while one is active, and after one has failed it must be recovered instead.
- **REF-05:** Processing makes up to five attempts with exponential backoff from 30 seconds and a
  10-second provider timeout. Success records the refund, marks the order refunded and creates the
  refund email in one transaction. Failure leaves the order confirmed and paid.
- **REF-06:** A failed request is recovered manually by retrying the same request with the same
  provider idempotency key and a fresh attempt budget. Recovery works after the 30-day window.
- **REF-07:** The simulated refund provider always succeeds; tests inject failures. Customers
  cannot choose a refund outcome.
- **REF-08:** A refund restores neither stock nor coupons, and does not change customer counters.

## 8. Notifications

- **NOT-01:** Order and refund confirmation emails are created, with their delivery job, in the
  same transaction as the payment or refund success. They are rendered from the immutable snapshot
  in HTML and plain text, and name the order by the reference the web app shows. The order
  confirmation lists each line before discounts and VAT, then the items subtotal, discounts,
  shipping, VAT with its rate, and the total paid.
- **NOT-02:** Delivery is asynchronous. A failed email never changes an order, payment or refund.
- **NOT-03:** Each attempt holds a lease on the notification and calls the provider outside any
  transaction, with a 10-second timeout. Duplicate, stale and late jobs change nothing.
- **NOT-04:** Five attempts per cycle (the first plus four retries), with exponential backoff from
  30 seconds and jitter. Permanent failures are not retried. An exhausted notification is `failed`
  and kept.
- **NOT-05:** A failed notification can be resent from order management. The resend keeps the
  notification's identity and starts a new cycle of attempts.
- **NOT-06:** Sweeps every minute resend the job of any pending notification or refund whose job
  was lost, keeping its attempt count.
- **NOT-07:** The simulated email provider deduplicates by notification id, durably, and a tag in
  the recipient address selects a test outcome (`+email-bounce`, `+email-down`, `+email-flaky`,
  `+email-timeout`). Exactly-once delivery is not claimed for real providers.

## 9. Customer statistics

- **STA-01:** Supplied `completedOrdersCount` and `abandonedOrdersCount` values are kept, including
  history without local orders.
- **STA-02:** `completedOrdersCount` increases once per successful payment, in its transaction.
  Refunds do not decrease it.
- **STA-03:** `abandonedOrdersCount` increases once when an unpaid order expires, in the same
  statement. Browsing, carts, failed payment attempts and refunds do not count.
- **STA-04:** Statistics are informational: shown read-only in order management, and never used for
  eligibility or pricing.

## 10. Order management and the web app

- **MGT-01:** Orders are listed newest first, with a status filter (an overdue pending order counts
  as expired), search by exact order id, displayed order reference (the id's last eight hex
  digits, which several orders may share, so every match is listed) or part of the customer's
  email or name, and pagination.
- **MGT-02:** Order details show the snapshot, payment status, payment attempts, refund requests and
  refund, emails, the customer's live statistics, and the actions the backend currently allows.
- **MGT-03:** The browser shows prices, totals, statuses, deadlines and actions as the API returns
  them, and calculates nothing financial. The payment countdown is corrected to the server's clock;
  the server still decides expiry.
- **MGT-04:** The browser sends one idempotency key per intended order, payment or refund, keeps it
  across network failures and server errors, and replaces it after any definitive answer.

## 11. Operations and data

- **OPS-01:** Background work never depends on the browser. Jobs survive process restarts, and a
  business change commits or rolls back together with the jobs it needs.
- **OPS-02:** The API and worker are separate processes that scale independently. Migrations run
  as an explicit step, never at startup.
- **OPS-03:** Completed and failed jobs of the business queues are kept for 30 days, sweep jobs for
  a day. Failed notifications and refund requests are business records and are never deleted.
- **DAT-01:** No real Fena records are in the repository. Development uses clearly labelled
  synthetic fixtures. The seed validates everything before writing, inserts only missing records,
  and never resets stock, counters, orders or financial records.
- **DAT-02:** The module runs locally without credentials. Trace export is opt-in.

What must change before production (authentication, real providers, rate limiting and more) is
listed in [production-readiness.md](production-readiness.md).
