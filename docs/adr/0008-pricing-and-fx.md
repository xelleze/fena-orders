# ADR 0008: Pricing engine and FX

- Status: accepted (Prompt 005; corrected in Prompt 005.1)
- Date: 2026-12-11

## Context

Checkout needs one authoritative calculation of what a customer would pay: price resolution across
GBP and EUR, coupons, shipping and VAT. The calculation must be exact, deterministic and
reproducible later, when an order is created (Prompt 006). Prices in the other currency need a
GBP/EUR rate, which must work offline by default and come from a live provider only when chosen.

## Decision

### Layers

| Concern | Location |
|---|---|
| Arithmetic, policy, price resolution, coupons, shipping, VAT | `packages/domain` (`money`, `decimal`, `fx`, `pricing-policy`, `price-resolution`, `checkout-input`, `checkout-pricing`). Pure, no I/O |
| Orchestration, provider contract, FX cache policy, fingerprint, views | `packages/application` (`checkout`, `exchange-rates`, `checkout-fingerprint`, `prices`, `catalog`) |
| Queries, including the guarded FX upsert | `packages/db/queries` (`products`, `coupons`, `customers`, `exchange-rates`) |
| Concrete providers | `packages/providers` (`simulated`, `frankfurter`) |
| Provider selection and routes | `apps/api` (`utils/exchange-rates.ts`, `checkout/checkout.router.ts`) |

Dependencies are passed as plain objects (`previewCheckout({ db, exchangeRates, logger }, input)`).

### Arithmetic

- **Units:** money is `bigint` minor units, rates are basis points, and every intermediate is a
  `bigint`. Nothing passes through floating point.
- **Rounding:** one rule, half-up on non-negative values: `(2n·a + b) / 2b`.
- **FX rates:** exact decimals (`units / 10^scale`), parsed from text and never from a JS number.
  - GBP→EUR is `amount · units / 10^scale`. EUR→GBP is `amount · 10^scale / units`.
  - Both use the one canonical GBP→EUR rate and round once, half-up, so no rounded reciprocal
    exists.
- **Bounds:** these are checked separately.
  - The payable total may be at most 10,000,000 minor units (`ORDER_LIMIT_EXCEEDED`).
  - Every serialized amount must lie within `Number.MAX_SAFE_INTEGER`. A stored unit price outside
    that range is a 500; a derived amount outside it is `ORDER_LIMIT_EXCEEDED`.

### Calculation order

1. **Consolidate items.** Merge duplicate product IDs, then apply the limits: at most 100 units per
   product, 50 products and 1,000 units in total. Lines are ordered by product ID.
2. **Normalize coupon codes.** Trim, validate, upper-case and de-duplicate them. A code is 1–64
   characters from `A–Z a–z 0–9 _ -`, checked on the trimmed input *before* upper-casing, so a
   Unicode case mapping (`ß`→`SS`, `ﬀ`→`FF`, `ı`→`I`) cannot turn an invalid code into a valid
   one. At most 5 codes, sorted by ordinal order. `parseCouponCode` in `packages/domain/coupon.ts`
   is the only normalizer; checkout and seed planning both use it.
3. **Look up the customer** by email. Country and currency come only from the customer record.
4. **Load the products.** Reject unknown products, insufficient stock (unless overselling is
   allowed) and products with no price in either currency.
5. **Resolve unit prices.** Use the explicit price in the order currency, including zero.
   Otherwise convert from the other currency with one rate snapshot per calculation, rounding the
   unit price before multiplying by quantity.
6. **Classify coupons.** In this precedence: `unknown`, `expired`, `invalid_rate` (outside 1–9,999
   bps), `already_redeemed`, `no_matching_products`. A coupon with a `null` category matches every
   line, including uncategorized lines. Otherwise the category must match exactly.
7. **Discount each line.** Eligible coupons apply in code order, each to the amount the previous
   one left, each rounded half-up. Every eligible coupon records an entry on every matching line:
   coupon, category, rate, per-line position, before, discount, after.
8. **Reject a free paid line.** A positive line that coupons reduce to zero is rejected
   (`COUPON_COMBINATION_REJECTED`). Zero-priced lines are valid.
9. **Drop coupons with no monetary benefit.** A coupon whose discounts, summed over all lines
   after step 7, are zero is ignored as `no_monetary_benefit` and is not applied. This covers a
   coupon that matches only zero-priced lines and one that rounds to zero everywhere. A coupon
   that discounts any line stays applied, including its zero entries on other lines. A zero
   discount leaves every remaining amount unchanged, so recalculating without the dropped coupons
   changes no other discount, only later positions. `no_monetary_benefit` comes after every
   other reason.
10. **Line VAT.** Apply the delivery country's rate (GB 2,000, IE 2,300 bps) to each discounted
   line, rounded half-up.
11. **Shipping.** It is free when the discounted subtotal before VAT is at least GBP 10,000 or
    EUR 12,000 minor units. Otherwise the fee is GB/GBP 499, GB/EUR 599, IE/GBP 699 or IE/EUR 799.
    Shipping is charged once per order and is never discounted. Its VAT is rounded separately.
12. **Totals.** VAT is product VAT plus shipping VAT. The total is the discounted subtotal plus
    shipping plus VAT.

These satisfy every arithmetic identity in the `orders`, `order_items` and `order_item_discounts`
check constraints. A generated-input test asserts them.

### FX providers

- **Contract:** `ExchangeRateProvider { id, fetchGbpEur() }`. It returns an exact decimal and an
  observation date, or a failure with a reason (`timeout`, `network`, `http_status`,
  `invalid_response`) and a `retryable` flag.
- **Simulated (default):** `FX_PROVIDER=simulated`, rate `FX_SIMULATED_RATE` (default `1.15`). No
  network. It is observed "today" in UTC, so it never ages out.
- **Frankfurter v2:** only with `FX_PROVIDER=frankfurter`.
  - **Request:** `GET {FRANKFURTER_BASE_URL}/v2/rate/GBP/EUR`. No credentials, a 5 s timeout and no
    redirects.
  - **Parsing:** the JSON body is parsed with a reviver that keeps the rate's literal source text.
  - **Validation:** the base must be GBP and the quote EUR. The rate must be positive. The date
    must be a real `YYYY-MM-DD` date that is not in the future.
  - **Failures:** timeouts, network errors, 429 and 5xx are retryable. Other statuses and malformed
    bodies are not.
- **No silent fallback:** live mode never falls back to the simulated rate.
- **Precision:** the rate keeps its JSON source text. It may have up to 64 significant digits;
  a longer one is refused as `invalid_response`, never rounded. `exchange_rates.rate` and
  `order_items.exchange_rate` are unconstrained `numeric` (no precision or scale), so PostgreSQL
  stores the text exactly. An integration test sends 49- and 64-digit rates through the provider
  parser, the cache row and a fresh read, then converts at rounding boundaries that a rate cut
  to 1.25 or 1.6 would round the other way.

### FX cache (`exchange_rates`)

- **Rows:** one row per provider ID, so simulated and live rates never mix.
- **Fresh:** a rate is served from the row while it was retrieved less than 6 hours ago and its
  observation date is at most 7 UTC calendar days old and not in the future. Otherwise the provider
  is called, outside any transaction or lock.
- **Saving:** a successful refresh that is acceptable is written with
  `ON CONFLICT … DO UPDATE … WHERE stored.observed_at <= new.observed_at`.
  - A slower, older refresh can never replace a newer observation, in any process.
  - The loser re-reads the row.
  - In-process coalescing of concurrent refreshes is an optimisation only.
- **Failed refresh:**
  - The row is not touched, so freshness is not extended.
  - The cached rate is used if its observation is still acceptable. Otherwise the result is
    `FX_UNAVAILABLE` (503).
- **Failure cooldown:** a refresh that fails, times out, returns an invalid response or returns
  an observation too old to accept starts a cooldown (`FX_FAILURE_COOLDOWN_SECONDS`, default 60,
  `0` disables).
  - **During the cooldown:** the provider is not called. The acceptable cached rate is used;
    otherwise `FX_UNAVAILABLE`.
  - **Ending:** the first request after expiry tries again. A success clears the cooldown.
  - **Scope:** it is process-local state in one exchange-rate service, so one provider and pair.
    It only limits outbound calls. Which rate is acceptable never depends on it, and database
    errors do not start it.
  - **Rejected alternatives:** a shared database or distributed cooldown adds state and locking
    for a rate-limiting optimisation. A background refresh loop adds a workload.
- **Old observations:** an observation older than 7 days that the provider has just returned is
  rejected and not stored, so a refresh cannot bypass the age limit.
- **Retrieval time:** `retrieved_at` is the retrieval time. `observed_at` is the provider's date at
  00:00 UTC.

### Fingerprint

- **Format:** `v2:` followed by the SHA-256 hex digest of a canonical JSON representation. Object
  keys are sorted, there is no whitespace, `bigint`s are decimal strings, and anything other than
  plain data is rejected.
- **Versions:**
  - `v1` (Prompt 005) is retired.
  - `v2` adds `pricingAlgorithm`, the `PRICING_ALGORITHM_VERSION` constant (now `2`, for
    zero-benefit coupons). Bump it whenever a rule changes what the same inputs cost. Bump the
    prefix whenever the canonical format changes.
  - No `v1` fingerprint was ever persisted, so nothing needs migrating.
- **Included:** the fingerprint and pricing-algorithm versions and the customer ID; country and currency; the VAT and shipping
  policy; and lines (product ID, quantity, unit price, price kind, source currency and price,
  canonical rate text, direction, subtotal, per-coupon entries, discount, net, VAT, total).
- **Also included:** applied coupons (ID, code, category, rate, position, discount), ignored
  coupons (code, reason) and all totals.
- **Excluded:** retrieval and observation times, the provider name, product names and the email.
  The same priced order from a newer observation of the same rate gives the same fingerprint.
- **Determinism:** item order, duplicate items, coupon-code case and duplicates do not change it,
  because everything is consolidated and sorted first.
- **Tests:**
  - Different customers give different fingerprints.
  - Equivalent requests give the same one.
  - Quantity, source and explicit price, rate, country, applied and ignored coupons each change it.
  - Provider, observation time and product names do not.
- **Not a credential:** it is an integrity check that anyone can recompute from the same inputs.
  It is not a secret, a signature or an authorization token. Comparing it at order creation is
  Prompt 006.

### API

- **`POST /checkout/preview`:**
  - **Request:** `{ email, items: [{ productId, quantity }], couponCodes? }`. Unknown keys are
    rejected, so client prices, country, currency or totals cannot be sent.
  - **Response:** `Cache-Control: no-store`.
  - **Read-only:** nothing is written except the FX cache.
- **Catalogue:** `GET /products` and `GET /products/:id` take an optional `currency` (`GBP`
  default, `EUR`).
  - Each product gains a `displayPrice`: either `available` (with the unit price and conversion
    metadata or `null`) or `unavailable` (`no_price` or `fx_unavailable`).
  - An FX failure never fails the catalogue.
- **New error codes**, in the existing `{ code, message }` body:

  | Status | Codes |
  |---|---|
  | 422 | `PRODUCT_NOT_FOUND`, `INSUFFICIENT_STOCK`, `PRICE_UNAVAILABLE`, `COUPON_COMBINATION_REJECTED`, `ORDER_LIMIT_EXCEEDED` |
  | 503 | `FX_UNAVAILABLE`, with its own message |

  An unknown customer stays 404 `NOT_FOUND`. Messages never echo submitted values.

### Observability

- **FX events logged:** cache hit (`debug`), miss, refresh success, refresh failure (with reason
  and `retryable`), stale rejection, refresh skipped during the cooldown (with `retryAfterMs`),
  fallback to the cached rate, and unavailability.
- **Pricing rejections:** logged with their kind only.
- **Never logged:** emails or request bodies.

## Consequences

- **Prompt 006** can recompute and compare the fingerprint, and persist the breakdown as-is. The
  breakdown already has the shape of the order and line snapshot.
- **Coupon codes** are matched with JS `toUpperCase()` against PostgreSQL `upper()`. The ASCII
  policy, plus `coupons_code_format_check` (migration `20261211094558_coupon_code_format`), keeps
  the two equal. Existing development codes already conformed.
- **Error details:** an error does not identify which product or coupon caused it, because the
  `{ code, message }` body has no details field.
- **Zero-benefit coupons** are never applied, so they are never redeemed.
- **Stale provider data:** if the live provider keeps returning a stale observation, nothing is
  cached. The cooldown limits this to one call per process per cooldown period.
- **Several processes:** each API process has its own cooldown, so N processes may each call the
  provider once per period.
