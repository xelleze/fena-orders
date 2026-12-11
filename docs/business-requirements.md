# Fena Orders — Business requirements baseline

Status: Final for the assessment submission (Prompt 009). The few policies still open are listed in section 11.  
Basis: Fena Full-Stack Engineering Assessment, sections 3, 5, 6, 7 and 8; lead engineer decisions in rounds 1 to 8 and Prompts 003 to 009.

This document records the business rules and the assumptions made where the brief was silent. Sections 1 to 10 are the original baseline; sections 12 to 18 record the decisions that closed its open details, and a later decision supersedes an earlier one. It is not a schema or API specification: those are in the ADRs and `docs/api.md`.

## 1. Assessment scope and engineering foundation

The required Orders module supports product browsing, order creation for existing customers, eligible coupons, UK and Ireland VAT, payment simulation, automatic expiration after ten minutes, asynchronous confirmation emails, full simulated refunds and order management. Customer registration, authentication, authorization, customer management and product management are excluded. Local execution is required; real integrations and deployment are not required. The additional FX, shipping, global stackable coupons, asynchronous refunds, and refund emails below are lead-approved extensions, not assessment requirements.

The repository is an existing foundation, not a greenfield project. Latest reported baseline: Node.js 22.12+ for backend and workers; Bun for tooling only; Bun workspaces/Turborepo; Elysia and its Node adapter; Eden Treaty; React/Vite, TanStack Router/Query/Form, Tailwind and shadcn-style Base UI components; ArkType; PostgreSQL 18, Drizzle and node-postgres; pg-boss; existing AppError/Result conventions; UUIDv7 for new relational entities, supplied IDs preserved; Pino/OTel; Vitest on Node and real PostgreSQL integration tests; Playwright; Docker Compose; GitHub Actions; Oxlint/Oxfmt/Knip/Sherif; ADRs/Mermaid. No separate contracts package initially. OpenAPI is optional documentation, not the contract source of truth. No Redis. Transactional enqueueing is verified against real PostgreSQL and pg-boss (`tests/integration/transactional-enqueue.int.test.ts`).

## 2. Inventory (approved round 2.1)

- INV-01: Carts and created unpaid orders do not reserve inventory.
- INV-02: Validate product availability on order creation and revalidate authoritatively during payment. For products not allowing out-of-stock sales, sufficient stock is required.
- INV-03: Deduct all purchased quantities atomically only on successful payment. Signed available inventory may become negative only where out-of-stock selling is allowed.
- INV-04: Failed payments and expired orders do not change inventory. There is no reservation-release process.
- INV-05: Order creation is all-or-nothing. No silently omitted items or reduced quantities. Consolidate duplicate product IDs before pricing and inventory checks (previously proposed pricing convention; confirm exact request validation in API design).
- INV-06: Created order contents and financial amounts are immutable. Changes require a new order.
- INV-07: If stock becomes unavailable at payment, reject the payment, keep the order unpaid, and permit retry before its original deadline. No partial stock deductions.
- INV-08: Refunds do not restore inventory (round 2.6 supersedes earlier restocking proposal).

## 3. Customer identification (approved round 2.2)

- CUS-01: Anonymous catalogue and cart; identify the customer by email at checkout. An order cannot be created for an unknown email.
- CUS-02: Trim emails and compare case-insensitively. Do not normalize plus aliases or dots. Enforce normalized uniqueness and detect seed collisions.
- CUS-03: Stored delivery country (GB/IE) and order currency (GBP/EUR) are authoritative and independent. All four combinations are supported. Do not trust client-supplied country or currency as checkout authority.
- CUS-04: Return minimal customer context. Do not expose full customer records or coupon collections on lookup. Validate customer and coupon eligibility on the server at order creation.
- CUS-05: Separate storefront and order management areas in one React application. Order management is a local demonstration, not an authenticated administrative interface. Email identification is not authentication; use synthetic data and document production access-control limitations.

## 4. Pricing, VAT, FX and shipping (approved rounds 2.3 and 2.5)

- PRI-01: Anonymous catalogue has a GBP/EUR selector, default GBP, with clearly labeled VAT-exclusive prices. Customer currency overrides browsing preference at checkout.
- PRI-02: Prefer an explicit product price in the target currency. If unavailable, convert from the other currency. If neither price exists, the product is unavailable. Do not silently remove items from a cart.
- PRI-03: Live FX provider with a sufficiently recent cached fallback; if no acceptable rate exists, reject conversions. Provide a deterministic local provider for reproducible setup/testing. Explicit currency prices do not require FX. Exact provider, cache policy and local default are open (section 11).
- PRI-04: Standard VAT is determined by delivery country, not currency: GB 20% (2,000 bps), IE 23% (2,300 bps). Centralized domain configuration and order snapshots. Sources: https://www.gov.uk/vat-rates and https://www.revenue.ie/en/vat/vat-rates/search-vat-rates/current-vat-rates.aspx . These are assessment assumptions based on standard rates, not a full tax compliance engine.
- PRI-05: Monetary values use integer minor currency units; percentages use integer basis points. Use exact arithmetic and explicit rounding, with range/overflow validation. Converted unit prices are rounded to the nearest minor unit before line calculation; retain source price/currency and rate details.
- PRI-06: Apply eligible discounts before VAT. Round half-up at line level. Sum line subtotals, discounts, discounted net amounts, VAT and gross totals. For stacked discounts, sequential application is approved; exact ordering/rounding within the sequence remains open.
- PRI-07: Free shipping when discounted product subtotal (excluding VAT) reaches GBP 100 or EUR 120, according to order currency. Otherwise charge one country/currency-specific flat fee (see table). Shipping is not coupon-discountable, is subject to the same standard VAT rate, and is included in full refunds. No quantity/category dependent delivery fees, fulfilment or external shipping integration.
- PRI-08: Backend checkout preview is non-persistent; does not reserve stock or start expiration. On creation recalculate from authoritative inputs; if the breakdown changes, require explicit customer reconfirmation. The exact preview token/version contract is deferred to API design.
- PRI-09: Snapshot order currency, delivery country, VAT rate, applied coupons/rates, line product names/categories, quantities, original unit prices, conversion metadata where applicable, all line and order totals, shipping and its VAT. Existing orders are never repriced by later product, FX, VAT or coupon changes. Payments and refunds use the persisted amount and currency.
- PRI-10: No other taxes, duties, payment or FX surcharges have been approved.

Approved shipping rates, fictional assessment policy, excluding VAT:

| Delivery country | GBP | EUR |
|---|---:|---:|
| GB | 499 | 599 |
| IE | 699 | 799 |

## 5. Coupons and discounts (approved rounds 2.4 and 2.5)

The assessment supplies customer-associated coupons with code, expired, percentage and nullable category. The lead has approved a global promotion model as an extension. Supplied coupon definitions are mapped into the global model; conflicting definitions are reported, never silently resolved (section 12).

- CPN-01: Global coupon definitions with globally unique normalized codes; each customer may redeem a given coupon once. This resolves the earlier inconsistent per-customer code-uniqueness selection, through the lead's subsequent approval of the global-code recommendation.
- CPN-02: Normalize codes by trimming and case-insensitive comparison (canonical uppercase proposed). Only unexpired and otherwise eligible coupons apply. Coupon category null applies to all products; otherwise category must match exactly. A coupon with no matching lines is ineligible.
- CPN-03: Multiple coupons may stack sequentially on remaining eligible line amounts. Apply in a deterministic order, independent of input order. Exact precedence and intermediate rounding are open.
- CPN-04: Discount percentages must be positive and below 100%. Reject a coupon combination that fully discounts a positive-priced line. Define rounding-to-zero and zero-price edge cases explicitly before implementation.
- CPN-05: Invalid coupons are ignored, with explicit customer feedback before order confirmation. Never silently change the amount after an order has been created. Do not disclose unrelated customer data.
- CPN-06: Coupon eligibility and discount amounts are snapshotted at creation. Honour a subsequently expired coupon until the original payment deadline. A previously redeemed single-use coupon is still grounds to reject payment.
- CPN-07: No coupon reservation. Consume applied coupons atomically with successful payment; failed payments and expiration do not consume them. Concurrent orders cannot both redeem the same coupon for the same customer. If unavailable at payment, reject payment without repricing; customer may create a new order.
- CPN-08: Refunds do not restore redemption eligibility. Historical redemption records remain intact.

## 6. Order and payment lifecycle (approved round 2.5)

| Order status | Payment status | Meaning |
|---|---|---|
| pending_payment | pending | Awaiting successful payment |
| confirmed | paid | Successfully paid, including while a refund is pending |
| expired | expired | Unpaid deadline elapsed |
| refunded | refunded | Full refund completed |

The table is the conceptual lifecycle; physical storage and derived fields remain a schema decision. Individual actual simulated payment attempts have succeeded/failed outcomes separate from the order lifecycle.

- PAY-01: Order creation persists immutable order details and a deadline of creation time + ten minutes, and atomically enqueues its expiration job.
- PAY-02: Failed simulated payments are recorded but leave the order pending. Unlimited retries are allowed before the original deadline. No deadline extension, stock deduction, coupon consumption, or completed counter increment on failure.
- PAY-03: At or after the deadline, payments are rejected even if the worker has not run. Use the database clock at the decisive transition after relevant lock waits. Delayed jobs plus periodic sweep persist expiration independently of browser activity. The exact sweep interval and read behavior for overdue but not-yet-transitioned rows remain open.
- PAY-04: Only pending orders can become confirmed or expired; only confirmed orders can become refunded. No manual cancellation, reopening, or repeat payment after successful payment.
- PAY-05: Successful simulated payment atomically validates order and deadline, revalidates stock and coupon availability, deducts inventory, consumes coupons, records payment, confirms the order, increments completed statistics and creates/enqueues confirmation notification. No email delivery or FX lookup in this transaction.
- PAY-06: Record actual successful and failed simulated payment attempts. Distinguish business validation rejection (e.g. unavailable stock) from actual simulated payment failure. Persisted rejection/idempotency details to be finalized.
- PAY-07: Explicit idempotency keys for order creation, payment attempts and refund requests. Same key/same payload replays the prior outcome; different payload is a conflict. New intended attempts use new keys. Database state guards and uniqueness protect business effects. Key scope, retention and exact response replay to be defined.
- PAY-08: Expiration and payment must serialize conflicting transitions across API/worker instances. Duplicate or stale expiration jobs must be harmless.

## 7. Refunds (approved rounds 2.6 and 2.7)

- REF-01: Only successfully paid orders qualify for a full refund, within 30 days of successful payment. Evaluate eligibility at refund-request acceptance, not eventual worker execution. Exact deadline boundary is open.
- REF-02: Refund the entire original successful payment in its original currency, including taxes and shipping. No partial refunds or client-supplied refund amounts.
- REF-03: Do not restore inventory or coupons; do not decrement lifetime completed count.
- REF-04: Asynchronous pg-boss refund processing. Persist refund request and enqueue processing job atomically. Keep order confirmed/paid while refund is pending or processing; expose separate refund status.
- REF-05: Refund request lifecycle: pending, processing, succeeded, failed. Temporary failures may return to pending. Exhausted retries leave order confirmed. Completed refund is the only transition to refunded. Exact retry and recovery policy is open.
- REF-06: Create a dedicated immutable financial refund record only on success, retain original payment, and prevent more than one successful full refund per payment. Prevent simultaneous active requests for the same payment; exact retry/re-request policy is open.
- REF-07: Use simulated refund provider, with successful simulation and technical failure tests. No user-controlled refund outcome feature required. Refund completion atomically records refund, updates order and creates/enqueues its confirmation notification.
- REF-08: Simple refund confirmation email is included (round 2.7 explicitly supersedes initial outside-scope selection).

## 8. Notifications, providers and workers (approved round 2.7)

- NOT-01: Simulate the external provider, not the system. Real business workflows, database persistence, state transitions, queues, workers, retries, error handling and observability. Replaceable payment/refund, email and FX provider boundaries. Actual payment/email integrations are not required.
- NOT-02: Persist order and refund confirmation notifications; enqueue atomically with respective business success. Email rendering/delivery is asynchronous and does not delay successful payment/refund or change financial status on delivery failure.
- NOT-03: Generate simple HTML and plain-text messages from immutable order/refund data. Order confirmation includes order details; refund confirmation includes order reference, refund reference, amount and currency.
- NOT-04: Dedicated notification records separate from queue history. Track delivery status, attempts and completion. Preserve failed notifications. Exact storage and status transitions deferred to schema design.
- NOT-05: Simulated delivery supports success, temporary failure, permanent failure and timeout; deterministic behavior across worker restarts. Proposed defaults previously presented: 10-second provider timeout and jitter where supported; verify exact settings during worker design.
- NOT-06: Five total automatic attempts (initial attempt plus four retries), exponential backoff starting at 30 seconds; permanent errors should not be retried. Shorter delays permitted in tests. Exhaustion marks notification failed.
- NOT-07: Manual retry from local management UI uses the same notification identity, with a new execution cycle. Guard against duplicate active executions.
- NOT-08: Stable notification identities, durable simulated provider deduplication and idempotent handlers. Do not claim exactly-once external delivery; real providers may require idempotency or reconciliation.
- NOT-09: One independently running Node worker application, configurable job handlers and concurrency: order expiration, periodic expiration recovery, refund processing, notification delivery. Deployment can later separate worker groups without separate codebases.
- NOT-10: Jobs survive API/worker restarts; queue and business data must commit/rollback together where required. Integration tests must demonstrate this using real PostgreSQL and pg-boss. Returning an error Result must not commit partial changes.

Real financial providers cannot join PostgreSQL transactions. A future integration requires explicit intermediate states, provider idempotency, external calls outside database transactions, reconciliation/webhooks and potentially a revised workflow. A replaceable interface is an extension point, not proof of production payment readiness.

## 9. Customer statistics (approved round 2.8)

- STA-01: Preserve supplied completedOrdersCount and abandonedOrdersCount, including historic counts without matching local order records.
- STA-02: Increment completedOrdersCount once on successful payment, in the same transaction. Refunds do not decrement it (lifetime successful purchases).
- STA-03: Increment abandonedOrdersCount once when an unpaid order transitions to expired, in the same transaction. Browsing, carts, failed attempts, and refunded orders do not count as abandonment.
- STA-04: Atomic database increments and guarded transitions prevent lost updates and double counting. No analytics worker or separate store.
- STA-05: Statistics are informational only, read-only in local order management. No customer restrictions, risk scoring, loyalty or coupon eligibility based on these fields.

## 10. Cross-cutting acceptance scenarios

Implementation prompts should select relevant tests and run existing quality checks on the actual repository. Required behavioral coverage includes:

- Unknown/normalized customer email, all four country/currency combinations, missing prices and explicit-price precedence, FX provider outage and cache boundary, shipping threshold, VAT and half-up rounding, category-specific stacking and invalid-coupon feedback, changed checkout preview and historical price snapshots.
- Multiple simultaneous purchases of limited stock, negative inventory only for permitted products, atomic multi-item payment, simultaneous single-use coupon redemption, payment/expiration race including lock waits, duplicate request replay and conflicting keys, failed payment with no financial side effects.
- Atomic application write/job commit and rollback, worker downtime/restart, sweep recovery, duplicated jobs, transactional customer increments including seeded history, concurrent refunds and boundary eligibility, refund success with no restocking/coupon restoration/counter decrement.
- Asynchronous email and refund flows, retry exhaustion, permanent failure, timeouts, manual notification retry, simulated delivery duplicate suppression and no effect of delivery failures on financial state.
- Complete storefront and local order-management journeys using synthetic data, with no external credentials needed for deterministic local testing.

## 11. Explicitly open policies / approval gates

Most of the original open policies were resolved in later rounds. What remains open is listed here and in `docs/production-readiness.md`.

| Area | Open decision |
|---|---|
| FX | Resolved in round 7 (section 14). |
| Coupons | Resolved: precedence, rounding, limits and zero-price handling in round 7; zero-benefit coupons and the code alphabet in round 8 (section 15); the seed mapping is approved (DB-10). |
| Refunds | Resolved in Prompt 007 (section 17). |
| Expiration | Resolved in Prompt 006 (section 16). |
| Idempotency | Resolved for order creation and payment in Prompt 006 (section 16); refund requests follow the same mechanism. |
| Validation | Open: request size limits beyond the checkout limits of section 14. No actual Fena seed records were supplied (section 12). |
| API/UX | Management UI resolved in Prompt 008 (section 18). Open: rate limiting of customer identification, per-item details in checkout and payment errors. Order reads are not access-controlled (section 16). |
| Infrastructure | Job recovery and retention resolved (sections 16 to 18). Production readiness is documented, not implemented (`docs/production-readiness.md`). |

## 12. Persistence decisions (approved, Prompt 003)

Design and rationale: `docs/adr/0006-database-architecture.md`.

- DB-01: PostgreSQL 18 with Drizzle ORM and node-postgres. Fourteen business tables. Declarative constraints, no triggers, restrictive deletes. Drizzle Kit migrations applied by the explicit migrate command; migration history is never rewritten once applied.
- DB-02: New entities use PostgreSQL-native UUIDv7. Supplied customer and product IDs are preserved verbatim as text.
- DB-03: Money is integer minor units (`bigint`), percentages are integer basis points, FX rates are exact `numeric`. Timestamps are `timestamptz`. Finite sets are PostgreSQL enums.
- DB-04: `orders.status` (pending_payment, confirmed, expired, refunded) is the only persisted lifecycle; payment status is derived by the application. The payment deadline is creation time + ten minutes.
- DB-05: The successful payment attempt is the payment record; at most one per order. Any number of failed attempts are kept.
- DB-06: One active (pending/processing) refund request per payment. One refund per payment and per request, always for the full original amount and currency. Refund eligibility is 30 elapsed days from successful payment, evaluated when the request is accepted (REF-01).
- DB-07: `exchange_rates` stores the latest canonical GBP→EUR rate per provider; simulated and live providers are distinct rows. Applied rates are snapshotted on order lines.
- DB-08: Idempotency records are unique per operation and key, store the request hash and a replayable outcome, and are retained indefinitely locally.
- DB-09: Supplied coupon definitions map into the global coupon model; conflicting definitions are reported and never resolved silently. Normalized email collisions and invalid records are reported. Re-seeding never resets inventory, customer statistics, orders or financial records.
- DB-10: No actual Fena customer or product records exist in the repository. Development uses clearly labelled synthetic fixtures (`packages/db/seed/seed-data/synthetic`). The coupon mapping (uppercase canonical code; identical definitions merge; per-customer association not stored) is approved.

Row-level constraints do not enforce cross-table arithmetic, lifecycle transitions or immutability; those remain transactional application invariants (ADR 0006).

## 13. Catalogue and identification APIs (approved, Prompt 004)

Conventions and rationale: `docs/adr/0007-api-conventions.md`.

- API-01: `GET /products` and `GET /products/:id` are public and read-only. Optional category filter `furniture`, `electronics` or `uncategorized`; cursor pagination in stable product-id order; default page size 20, maximum 100. Supplied text product IDs are used as-is.
- API-02: Products expose `id`, `name`, `shortDescription`, `category`, `availableQuantity`, `allowSellingWhenOutOfStock` and `priceList.gbpMinor`/`eurMinor`. Prices exclude VAT; a missing price is `null`, zero is a valid price, unpriced products stay visible. `availableQuantity` is the signed stock floored at zero; stored stock is never changed by browsing. No conversion, tax, shipping or discount is calculated.
- API-03: Money crosses the API as integer minor units in JSON numbers; a stored amount outside the exact JSON integer range fails the request (500) instead of losing precision.
- API-04: `POST /customers/identify` takes `{ "email" }` in the body, never the URL. The email is trimmed, limited to 254 characters and matched case-insensitively. The response is only `name`, `deliveryCountry` and `orderCurrency`, with `Cache-Control: no-store`. No customer is created or modified, and no session or token is issued.
- API-05: Errors use the existing `{ code, message }` body: 404 `NOT_FOUND`, 422 `VALIDATION`, 500 `INTERNAL`, 503 `SERVICE_UNAVAILABLE` (temporary database failure). Error bodies never contain database messages, SQL, stack traces or the rejected input.
- API-06: Customer identification is not authentication. Anyone who knows an email can read that customer's name, delivery country and currency, and the endpoint can confirm whether an email exists. This is accepted for the local assessment only; production needs authentication and rate limiting.

## 14. Pricing engine, FX and checkout preview (approved round 7, Prompt 005)

Design and rationale: `docs/adr/0008-pricing-and-fx.md`. Section 4 and 5 rules still apply; this section records the decisions that closed their open details.

- PRC-01: Arithmetic uses integer minor units, basis points and `bigint` intermediates, with one rounding rule: half-up. FX rates are exact decimals, never floating point. The maximum payable order total is 10,000,000 minor units; serialization bounds (JSON safe integers) are validated independently.
- PRC-02: VAT GB 2,000 bps and IE 2,300 bps. Shipping excluding VAT: GB/GBP 499, GB/EUR 599, IE/GBP 699, IE/EUR 799. Free shipping when the discounted subtotal before VAT is at least GBP 10,000 or EUR 12,000 minor units (inclusive). Shipping is charged once, never discounted, and carries VAT rounded separately.
- PRC-03: Price resolution: an explicit price in the order currency (zero included) needs no FX. Otherwise convert from the other currency with the single canonical GBP→EUR rate in either direction, round the unit price half-up, then multiply by quantity. Neither price means the product is unavailable. Conversion metadata (source currency and price, exact rate, direction, provider, observation date) is kept.
- PRC-04: FX providers: the simulated provider (1 GBP = 1.15 EUR, offline, deterministic, never stale) is the default. Frankfurter v2 (`/v2/rate/GBP/EUR`) is used only when explicitly configured, with a 5 s timeout and no credentials; live mode never falls back to the simulated rate.
- PRC-05: FX cache: latest GBP/EUR per provider in `exchange_rates`. Refresh becomes due 6 hours after a successful retrieval. A live observation is acceptable for at most 7 UTC calendar days and never if dated in the future. A failed refresh does not extend freshness; an acceptable cached rate is used after a failure, otherwise conversions fail with `FX_UNAVAILABLE`. An older observation never overwrites a newer one. One rate snapshot per calculation; no provider calls while holding database locks. A failed refresh starts a failure cooldown (FXC-01).
- PRC-06: Checkout limits: at most 100 units per product (after consolidating duplicates), 50 distinct products, 1,000 units in total, 5 distinct coupon codes of 1–64 ASCII characters (CPC-01). Empty orders, non-positive or fractional quantities, unknown products and insufficient stock (unless overselling is allowed) are rejected. No reservation.
- PRC-07: Coupons: eligible when the code exists, is not expired, has a rate in 1–9,999 bps, has not been redeemed by this customer and matches at least one line. Codes stack in ascending ordinal order of the normalized code, each on the amount remaining, each rounded half-up per line. Ignored codes are reported with a reason (`unknown`, `expired`, `invalid_rate`, `already_redeemed`, `no_matching_products`, `no_monetary_benefit`). A combination that reduces a positive line to zero is rejected; zero-priced products remain valid.
- PRC-08: `POST /checkout/preview` returns the full breakdown, applied and ignored coupons and a versioned SHA-256 fingerprint. It creates no order, reservation, redemption, counter change or job; only the FX cache may be written. The fingerprint detects a changed calculation; it is not authentication. The catalogue accepts an optional display `currency` (default GBP) and marks each product's display price available or unavailable without ever failing on FX.
- PRC-09: Superseded by ZB-01 (round 8): a coupon with no monetary benefit is ignored, never applied.

## 15. Pricing corrections and round 8 decisions (approved, Prompt 005.1)

- ZB-01: A coupon applies only if its total discount across all lines, after sequential calculation, is positive. A coupon that matches only zero-priced lines or rounds to zero everywhere is ignored with `no_monetary_benefit`, is absent from the applied list and is never redeemed. A coupon that discounts at least one line stays applied even where it rounds to zero on another. Dropping a zero-benefit coupon changes no other coupon's discount, only later positions. Ignore precedence: `unknown`, `expired`, `invalid_rate`, `already_redeemed`, `no_matching_products`, `no_monetary_benefit`. The fully-discounted-line rejection is unchanged.
- CPC-01: Coupon codes are 1–64 characters from `A–Z a–z 0–9 _ -`. The trimmed input is validated before upper-casing, so Unicode case mappings (for example `ß`, `ﬀ`, `ı`, `ſ`) cannot turn an invalid code into a valid one. Codes are de-duplicated and sorted ordinally. Checkout, seed planning and the database lookup share one normalizer; the seed reports non-conforming codes instead of rewriting them. A `coupons_code_format_check` constraint (new migration) enforces the alphabet, so the generated `upper(code)` column agrees with JavaScript.
- FP-01: The checkout fingerprint (`v2`) covers the customer ID, delivery country and currency, product IDs and quantities, source and resolved prices, the exact rate text and direction, applied coupons and every per-line discount, ignored outcomes, VAT and shipping policy, the whole breakdown and a pricing algorithm version. It excludes email, display names, the FX provider name and FX timestamps. Any change that alters what the same inputs cost bumps the pricing algorithm version; any incompatible format change bumps the fingerprint version.
- FX-01: Rates keep every digit from the provider's JSON text through unconstrained PostgreSQL `numeric` columns (`exchange_rates.rate`, `order_items.exchange_rate`) and back. Up to 64 significant digits are accepted; longer rates are refused, never rounded.
- FXC-01: After a failed, timed-out, invalid or stale-observation refresh, the process skips the provider for a cooldown (`FX_FAILURE_COOLDOWN_SECONDS`, default 60, 0 disables) per provider and pair. During the cooldown an acceptable cached rate is used, otherwise `FX_UNAVAILABLE`; timestamps are never extended and there is no simulated fallback. A successful refresh clears it. It is process-local, not shared state; correctness never depends on it. Accepted by the lead.
- OBS-01: Trace export is opt-in through `TRACE_EXPORTER` (`none` default, `axiom`) and independent of `NODE_ENV`. Production builds run with `NODE_ENV=production` and no credentials. `TRACE_EXPORTER=axiom` without `AXIOM_TOKEN` stops startup with a message naming the variable. `AXIOM_TRACES_URL` overrides the endpoint. W3C trace context propagates without Baggage.
- DEP-01: The tested ORM is `drizzle-orm` and `drizzle-kit` `1.0.0-rc.5-ab785fc`, pinned exactly in every manifest. The earlier `^1.0.0-rc.6` range resolved to this build because, in semver, its alphanumeric prerelease identifier `5-ab785fc` sorts above the numeric `6`. The lead confirmed this pin; there is no upgrade.
- QA-01: Automated testing is risk-based. Concurrency is verified against real PostgreSQL. There is no arbitrary global coverage target.
- QA-02: End-to-end tests use Playwright with Chromium in desktop and mobile configurations.
- ARC-01: The production architecture stays vendor-neutral. Axiom is one optional OTLP destination, not a dependency.
- DOC-01: Documentation stays concise. AI usage is documented through representative examples, not an exhaustive log.

## 16. Orders, payments and expiration (Prompt 006)

Design and rationale: `docs/adr/0009-orders-and-payments.md`.

- ORD-01: `POST /orders` takes the preview request plus the preview's `fingerprint`. The order is recalculated with the same code as the preview; a different fingerprint is refused with 409 `CHECKOUT_CHANGED`, and the customer previews and confirms again. The order snapshot (customer name and email, country, currency, VAT rate, lines, conversion, per-line coupon discounts, totals) is immutable. The deadline is the database's creation time + 10 minutes. No stock or coupon is reserved.
- ORD-02: Creation and its `order.expire` job (start after the deadline, singleton per order) commit together.
- ORD-03: `POST /orders/:id/payments`, with an optional simulation instruction `simulate: "success" | "decline"` (default success), locks the order, the customer, then the products in id order. In one transaction it checks the status, then the deadline against `clock_timestamp()` once every lock is held, revalidates stock and coupon redemption, deducts stock, redeems the order's coupons, records the succeeded attempt, confirms the order, increments `completedOrdersCount` and creates a pending `order_confirmation` notification.
- ORD-04: Business rejections (`ORDER_NOT_PAYABLE`, `ORDER_EXPIRED`, `INSUFFICIENT_STOCK`, `COUPON_ALREADY_REDEEMED`) record no attempt and change nothing. A simulated decline is a recorded failed attempt (201, `status: "failed"`) and leaves the order payable until its original deadline. An expired coupon is honoured; a coupon the customer has redeemed since is grounds to reject.
- ORD-05: Expiration: each order's delayed job, plus a sweep every minute (batches of `EXPIRATION_SWEEP_BATCH_SIZE`, default 100) for lost or delayed jobs. Both run one guarded statement that expires only pending orders past their deadline, skips rows a payment holds, and counts each as abandoned once. Reads show `expired` once the deadline has passed, before the worker records it; payment is refused from the deadline on.
- ORD-06: Idempotency: an `Idempotency-Key` header (1–255 visible ASCII characters) is required on order creation and payment. Keys are scoped per operation; the request hash is SHA-256 of the normalized request with sorted keys (normalized email, consolidated items, normalized coupon codes and fingerprint for creation; order id and effective simulation for payment). The same key and request replay the stored status and body (`Idempotent-Replayed: true`), including business rejections; a different request is 409 `IDEMPOTENCY_KEY_REUSED`. 5xx outcomes are not stored, so they can be retried. A concurrent request with the same key waits for the first and replays it.
- ORD-07: `GET /orders/:id` returns the order with lines, discounts, totals and payment attempts. Anyone with the order id can read it; acceptable only for the local assessment.
- ORD-08: The confirmation notification and its delivery job are created in the payment transaction (section 17).

## 17. Notifications, refunds and order management (Prompt 007)

Design and rationale: `docs/adr/0010-notifications-refunds-and-management.md`. Approved with the lead's Prompt 007 corrections.

- NTF-01: Order and refund confirmation notifications and their `notification.deliver` jobs are created in the same transaction as the payment or refund success. Emails are rendered from the immutable snapshot, in HTML and plain text.
- NTF-02: Each attempt claims the notification with a lease, calls the provider outside any transaction with a 10 s timeout, and settles only while it holds the lease. Duplicate, stale and late jobs change nothing. Five attempts per cycle, exponential backoff from 30 s with jitter; permanent failures are not retried. A crashed attempt is taken over once its lease lapses.
- NTF-03: The simulated provider deduplicates durably by notification id (`email_deliveries`). Recipient tags (`+email-bounce`, `+email-down`, `+email-flaky`, `+email-timeout`) select deterministic test outcomes.
- NTF-04: `POST /orders/:id/notifications/:notificationId/retry` restarts a failed notification with the same identity, a new execution generation and fresh attempts. Any other status is 409 `NOTIFICATION_NOT_RETRYABLE`.
- NTF-05: Recovery sweeps (`notification.recover`, `refund.recover`, every minute, 100 rows) resend the job of any pending row or lapsed lease that has no live job. They keep the attempt count and execution generation, so the retry budget is preserved. Delivery and refund queues allow one live job per row and generation.
- NTF-06: Terminal failures (permanent, five attempts used, or a lapsed final attempt) mark the row `failed` and end the job as failed without retry. Failed notifications and refund requests are kept; their jobs are kept for 30 days (OPS-01).
- RFD-01: `POST /orders/:id/refunds` (with `Idempotency-Key`) accepts a full refund of a confirmed order, decided against the database clock, and returns 202. It persists the request and its `refund.process` job together. The window is inclusive: a request at exactly 30 elapsed days (30 × 24 hours) after payment is accepted. Errors: 409 `ORDER_NOT_REFUNDABLE`, `REFUND_WINDOW_CLOSED`, `REFUND_IN_PROGRESS`, and `REFUND_RECOVERY_REQUIRED` once a request has failed.
- RFD-02: Processing uses the NTF-02 lease and attempt rules, with five attempts, 30 s exponential backoff and a 10 s timeout. Success records the refund for the original amount and currency, marks the order refunded and creates the refund confirmation, atomically. Failure leaves the order confirmed and paid.
- RFD-03: `POST /orders/:id/refunds/:refundRequestId/retry` recovers a failed request manually. It reuses the original request and its provider idempotency key, with a new execution generation and a fresh attempt budget, and works after the window has closed. No other independent refund operation is created. Any status other than `failed` is 409 `REFUND_NOT_RETRYABLE`.
- MGT-01: `GET /orders` lists orders newest first (UUIDv7 cursor, 20 by default, 100 at most), filtered by `status` (overdue pending orders count as expired) and `search` (exact order id, or part of the customer email or name).
- MGT-02: `GET /orders/:id` returns the snapshot with payment status, payment attempts, refund requests and refund, notifications, live customer statistics and backend-calculated `availableActions` (`pay`, `refund`; `retry` per failed notification or refund request).

## 18. Web app and final corrections (Prompts 008 and 009)

Design and rationale: `docs/adr/0011-web-app.md`.

- WEB-01: One React app with a storefront (catalogue, cart, checkout, payment page) and a separate order management area. Management is unauthenticated, for the local demonstration only (CUS-05).
- WEB-02: Prices, totals, statuses, deadlines and available actions are displayed as the API returns them. Nothing financial is calculated or updated optimistically in the browser.
- WEB-03: The browser creates one idempotency key per intended order, payment or refund, keeps it across transport failures and 5xx responses, and replaces it after any definitive answer.
- WEB-04: The payment countdown uses the server's clock. `GET /orders/:id` returns `serverTime` (database time); the browser corrects its own clock by the measured offset. The backend still decides expiry.
- OPS-01: Completed and failed jobs of the business queues (`order.expire`, `notification.deliver`, `refund.process`) are kept for 30 days; sweep jobs for one day. Provisioning updates existing queues in place; jobs already queued keep the retention they were sent with.
- SEED-01: Two synthetic customers carry email simulation tags (`+email-bounce`, `+email-flaky`), so email failure, retries and manual resend can be demonstrated from the UI.

No real credentials or real customer data are needed for the local demonstration. Changes to approved scope require lead approval.
