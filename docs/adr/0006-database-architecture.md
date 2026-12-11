# ADR 0006: Database architecture

- Status: accepted (Prompt 003; the coupon mapping was approved afterwards, DB-10)
- Date: 2026-12-11

## Context

The Orders module needs a relational model for the catalogue, coupons, immutable order snapshots,
payments, refunds, notifications, FX rates and idempotency. Later prompts implement the business
transitions. This ADR fixes the persistence foundation they build on, and records which invariants
PostgreSQL enforces and which remain the application's job.

## Decision

### Relational model

Fourteen tables, defined in `packages/db/schema` and created by the Drizzle Kit migration
`packages/db/migrations/<timestamp>_business_schema`. Later migrations only add constraints.

| Area | Tables |
|---|---|
| Catalogue | `customers`, `products`, `coupons` |
| Orders | `orders`, `order_items`, `order_item_discounts`, `coupon_redemptions` |
| Money movement | `payment_attempts`, `refund_requests`, `refunds` |
| Messaging | `notifications`, `email_deliveries` |
| Operations | `exchange_rates`, `idempotency_keys` |

```mermaid
erDiagram
    customers ||--o{ orders : places
    customers ||--o{ coupon_redemptions : redeems
    coupons ||--o{ coupon_redemptions : "redeemed as"
    coupons ||--o{ order_item_discounts : "applied as"
    orders ||--|{ order_items : contains
    orders ||--o{ coupon_redemptions : "consumes on payment"
    orders ||--o{ payment_attempts : "charged by"
    orders ||--o{ notifications : notifies
    products ||--o{ order_items : "snapshotted in"
    order_items ||--o{ order_item_discounts : "discounted by"
    payment_attempts ||--o{ refund_requests : "refund requested"
    payment_attempts ||--o| refunds : "refunded by"
    refund_requests ||--o| refunds : "completed by"
    notifications ||--o| email_deliveries : "delivered as"

    customers {
        text id PK "supplied"
        text email "trimmed"
        text email_normalized UK "generated lower(email)"
        delivery_country delivery_country
        currency order_currency
        int completed_orders_count
        int abandoned_orders_count
    }
    products {
        text id PK "supplied"
        product_category category "nullable"
        int in_stock "signed"
        bool allow_selling_when_out_of_stock
        bigint price_gbp_minor "nullable"
        bigint price_eur_minor "nullable"
    }
    coupons {
        uuid id PK
        text code
        text code_normalized UK "generated upper(code)"
        int discount_rate_bps
        product_category category "nullable"
        bool expired
    }
    orders {
        uuid id PK
        text customer_id FK
        order_status status
        currency currency
        int vat_rate_bps
        bigint total_minor
        timestamptz expires_at "created_at + 10 min"
    }
    order_items {
        uuid id PK
        uuid order_id FK
        text product_id FK
        currency currency "= order currency"
        int quantity
        currency source_currency
        numeric exchange_rate "nullable"
        bigint total_minor
    }
    order_item_discounts {
        uuid id PK
        uuid order_item_id FK
        uuid coupon_id FK
        int position
        bigint discount_minor
    }
    coupon_redemptions {
        uuid id PK
        text customer_id FK
        uuid coupon_id FK
        uuid order_id FK
    }
    payment_attempts {
        uuid id PK
        uuid order_id FK
        payment_attempt_status status
        bigint amount_minor "= order total"
    }
    refund_requests {
        uuid id PK
        uuid payment_attempt_id FK
        refund_request_status status
        int execution_generation
    }
    refunds {
        uuid id PK
        uuid refund_request_id FK
        uuid payment_attempt_id FK
        bigint amount_minor "= payment amount"
    }
    notifications {
        uuid id PK
        uuid order_id FK
        notification_type type
        notification_status status
    }
    email_deliveries {
        uuid id PK
        uuid notification_id FK
        text provider_reference
    }
    exchange_rates {
        uuid id PK
        text provider
        numeric rate "exact"
    }
    idempotency_keys {
        uuid id PK
        text operation
        text key
        text request_hash
    }
```

### Conventions

- **Naming:** snake_case through Drizzle's `snakeCase.table`. Constraints have explicit names, so
  `DbError.constraint` is stable and tests can assert it.
- **Timestamps:** every timestamp is `timestamptz`.
- **Enums:** PostgreSQL enums hold every finite set: currencies, countries, categories and statuses.
  The values come from `@orders/domain`, so TypeScript and SQL share one list.
- **Deletes:** every foreign key is `ON DELETE RESTRICT`. Nothing cascades, so history is never
  deleted by accident.
- **Triggers:** there are none. Constraints are declarative; anything they cannot express is
  enforced by the application in one transaction.

### Identifiers

- **New entities:** UUIDv7 from PostgreSQL 18's native `uuidv7()` column default. The IDs are
  time-ordered, so B-tree inserts stay local.
- **Supplied records:** customer and product IDs from the source data are kept verbatim as `text`
  primary keys.
- **ID format:** the only check is that an ID is non-blank, so any supplied format is accepted.

### Money and serialization

- **Amounts:** stored as `bigint` minor units. Drizzle maps them in `bigint` mode, so TypeScript
  sees `bigint`. Values never pass through floating point, and `JSON.stringify` throws on a
  `bigint`, so money cannot leak into a response unconverted.
- **API format:** exact integer JSON numbers, converted explicitly by the application layer
  ([ADR 0007](0007-api-conventions.md)).
- **Percentages:** integer basis points, as `int`.
- **FX rates:** unconstrained `numeric`, read in TypeScript as strings, so no precision is lost.
  Each order line snapshots its applied rate, provider and observation time. `exchange_rates` holds
  only the latest canonical GBP→EUR rate per provider.

### Immutable snapshots

- **Orders** copy the customer's name, email, delivery country and currency, the VAT rate, and
  every financial figure. Each row must satisfy these identities:
  - `net = subtotal − discount`
  - `vat = product_vat + shipping_vat`
  - `total = net + shipping + vat`
- **Order items** copy the product name, category, unit price and the conversion source. Each row
  must satisfy:
  - `subtotal = unit × quantity`
  - `net = subtotal − discount`
  - `total = net + vat`
- **Order item discounts** store each coupon's code, category, rate, position and
  before/after amounts.

Later product, coupon, FX or VAT changes never reach an existing order.

### Derived payment status

`orders.status` is the only persisted lifecycle: `pending_payment`, `confirmed`, `expired` or
`refunded`. The conceptual payment status (pending, paid, expired, refunded) is derived from it in
the application, so the two can never disagree.

A CHECK ties each status to its timestamps:

- `paid_at` falls in `[created_at, expires_at)`;
- `expired_at` is at or after `expires_at`;
- `refunded_at` is at or after `paid_at`.

None of these comparisons uses `now()`, so they stay true as time passes.

### Payment and refund records

- **Payment attempts:** every attempt is a row in `payment_attempts`, and the one successful
  attempt is the payment record; there is no separate payments table. A partial unique index
  (`WHERE status = 'succeeded'`) allows any number of failures but only one success per order.
- **Refund requests:** `refund_requests` carries the processing lease, attempt count and
  `execution_generation` for later recovery. A partial unique index over `pending` and `processing`
  allows one active request per payment. Failed requests are kept, and a new request may follow
  them.
- **Refunds:** `refunds` is created only on success. Unique keys on `payment_attempt_id` and
  `refund_request_id` allow one refund per payment and per request.

Composite foreign keys make inconsistent references impossible:

| Reference | Guarantee |
|---|---|
| `order_items (order_id, currency) → orders (id, currency)` | A line is priced in its order's currency |
| `coupon_redemptions (order_id, customer_id) → orders (id, customer_id)` | A redemption's order belongs to the redeeming customer |
| `payment_attempts (order_id, currency, amount_minor) → orders (id, currency, total_minor)` | An attempt charges exactly the persisted total |
| `refund_requests (payment_attempt_id, payment_status) → payment_attempts (id, status)`, with `payment_status` checked to be `'succeeded'` | Only a successful payment can be refunded |
| `refunds (refund_request_id, payment_attempt_id) → refund_requests (id, payment_attempt_id)` | A refund belongs to its request's payment |
| `refunds (payment_attempt_id, currency, amount_minor) → payment_attempts (id, currency, amount_minor)` | A refund is always the full original amount |

### Partial unique indexes and other indexes

The partial unique indexes are:

- `payment_attempts_one_success_per_order_idx`
- `refund_requests_one_active_per_payment_idx`

`orders_pending_expiration_idx (expires_at, id) WHERE status = 'pending_payment'` serves the
expiration sweep.

The other indexes support the access paths:

- `customers` by normalized email;
- `coupons` by normalized code;
- `products` by category;
- `orders` by `(customer_id, created_at)` and `(created_at, id)`;
- payment history by `(order_id, attempted_at)`;
- refund requests by `(payment_attempt_id, requested_at)`;
- notifications by `(status, lease_expires_at, id)`;
- coupon lookups on discounts and redemptions.

No index duplicates a primary key or unique constraint.

### Database versus application invariants

Verified by PostgreSQL, and covered by `tests/integration/schema-constraints.int.test.ts`:

- Keys, references, restrictive deletes, enum domains and NOT NULL columns.
- Normalized email and coupon-code uniqueness.
- Coupon codes of 1–64 ASCII letters, digits, hyphens and underscores
  (`coupons_code_format_check`). This keeps the generated `upper(code)` equal to JavaScript's
  upper-casing.
- Signed inventory only when overselling is allowed.
- Non-negative money and counters, positive quantities, and rates in `(0, 10000)` bps.
- Row-level financial identities and the ten-minute deadline.
- Status/timestamp coherence for orders, refund requests and notifications.
- Line currency and conversion metadata.
- One success per order; one active refund request per payment; one refund per payment and per
  request; refunds only for successful payments and for the full amount.
- One redemption per customer and coupon.
- Unique notification per order and type; one delivery receipt per notification.
- One rate per provider and pair.
- Unique idempotency key per operation, with coherent completion.

Left to transactional application logic (later prompts):

- Cross-row arithmetic:
  - order totals equal the sum of their lines;
  - a line's discount equals its discount rows;
  - discount rows chain `amount_before` → `amount_after` in `position` order.
- VAT rate by delivery country, shipping fees and thresholds, conversion and rounding arithmetic.
- Coupon eligibility:
  - category match;
  - not expired at creation;
  - each redemption matches a coupon applied to the order.
- Lifecycle transitions and their legality over time: a row only ever moves
  `pending_payment → confirmed/expired` and `confirmed → refunded`.
- Immutability of snapshots and financial records. No trigger blocks an `UPDATE`.
- Stock deduction, counter increments and coupon consumption at payment.
- The 30-day refund window, and creating a refund only once its request has succeeded.
- Leases, retries, execution generations and idempotent replay.

### Seed data

- **Source:** no supplied Fena records exist in the repository; the assessment brief defines only
  their shape. `packages/db/seed/seed-data/synthetic` therefore holds clearly labelled synthetic
  fixtures covering every case Prompt 003 lists.
- **Command:** `bun run db:seed` (or `node dist/seed.mjs` in the worker image). Set
  `SEED_DATA_DIR` to load a directory with the same `customers.json`/`products.json` shape instead.
- **Validation:** the planner validates every record before writing anything. It rejects:
  - invalid shapes;
  - duplicate or untrimmed IDs;
  - invalid emails;
  - normalized email collisions;
  - percentages outside `(0, 100)` or with more than two decimals;
  - negative stock without overselling;
  - conflicting definitions of one normalized coupon code.

  It reports every problem and writes nothing.
- **Coupon mapping (approved, DB-10):** customer-attached coupons become global coupons keyed by
  uppercase normalized code. Identical definitions from several customers merge into one coupon.
  Differing definitions are a conflict, never resolved silently. The source's coupon-to-customer
  association is not stored, because the approved model has no per-customer entitlement.
- **Writes:** one transaction inserts with `ON CONFLICT DO NOTHING`. Repeated runs never reset
  inventory, counters, orders or financial records. A database coupon whose definition differs
  from the seed, or an email collision with an existing customer, rolls the whole run back.

### Idempotency persistence

`idempotency_keys` stores the following per (operation, key):

- the request hash;
- a nullable response status and minimal JSON body;
- the completion time.

A row is either a claim (nothing completed) or a completed, replayable outcome with a status from
100 to 599. Rows are kept indefinitely in the local environment. Hashing, claiming and replay are
described in ADR 0009.

### Migrations

- **Generation:** Drizzle Kit generates the SQL. The worker's `migrate` entry point
  (`bun run db:migrate`, or the Compose `migrate` service) applies it, followed by pg-boss queue
  provisioning.
- **Upgrades:** a foundation database (empty Drizzle journal plus pg-boss) upgrades in place, and
  queued jobs survive (`tests/integration/database-migrations.int.test.ts`).
- **History:** applied migrations are never edited. Later changes are new migrations:
  - `20261211094558_coupon_code_format` (Prompt 005.1) adds `coupons_code_format_check`. Every
    existing development code already conformed, so it applies without touching data.
- **Tested versions:** `drizzle-orm` and `drizzle-kit` are pinned to exactly
  `1.0.0-rc.5-ab785fc`, the build every test and migration ran on.
  - The earlier `^1.0.0-rc.6` range resolved to it. Semver sorts the alphanumeric prerelease
    identifier `5-ab785fc` above the numeric `6`.
  - Upgrading is a separate, approved change.
- **Precision:** FX rates are unconstrained `numeric`, so any number of digits is stored exactly.
  Up to 64 are accepted from the provider; ADR 0008 has the round-trip test.

## Consequences

- Invalid financial rows are rejected at the database, whatever code path writes them.
- The composite keys add a few redundant columns:
  - `order_items.currency`;
  - `refund_requests.payment_status`;
  - unique keys on `orders` and `payment_attempts` that exist only as foreign-key targets.
- Every write path must still uphold the application invariants above in one transaction. Later
  prompts need concurrency tests for them.
- `bigint` money means API serialization must be explicit.

## Known limitations

- Immutability and legal status transitions are not enforced in the database, because there are
  no triggers.
- `exchange_rates` allows only the GBP→EUR pair. A new pair needs a migration.
- Synthetic seed data stands in for the real records. Loading real data that conflicts with stored
  coupons fails until the conflict is resolved by hand.
- Re-seeding never updates existing rows. Corrected source data for an existing ID is ignored, by
  design.
