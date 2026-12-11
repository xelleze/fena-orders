# Production readiness

The module runs locally with simulated providers and no access control. This is what would have to
change before it handled real customers and money, most important first. The target architecture
is in [architecture.md](architecture.md#proposed-production-architecture).

## P0: required before any real traffic

### Security and access control

- **Authentication.** Orders are readable by anyone who knows an order id, and
  `POST /customers/identify` confirms whether an email exists. Customers need sign-in, and an order
  must be readable only by its customer.
- **Authorization for order management.** `/manage` and the refund and retry endpoints are open.
  They need staff roles (support may resend emails, only finance may refund, for example) and an
  audit log of who refunded or retried what.
- **Rate limiting and abuse protection** at the edge: identification, checkout preview and order
  creation especially. Each unpaid order is cheap to create and lives for ten minutes.
- **TLS, security headers and CORS** for the production origins only. The API already checks the
  origin of cross-origin writes against `CLIENT_URL`.
- **Secrets** from a secrets manager. The only credentials today are the local `dev/dev` database
  password and the optional `AXIOM_TOKEN`.
- **Personal data.** Order snapshots keep the customer's name and email, and `email_deliveries`
  keeps rendered emails. Retention and erasure rules need to be agreed, balanced against the
  obligation to keep financial records.

### Real payment, refund and email providers

The interfaces are extension points, not proof of production readiness.

- **Payments are asynchronous in reality.** The simulated payment decides the outcome inside the
  payment transaction. A real provider needs:
  - an intermediate order state, such as `payment_processing`;
  - a signed, idempotent webhook endpoint that runs today's payment transaction;
  - provider idempotency keys and reconciliation for lost webhooks;
  - a rule for a payment authorised just before the deadline but confirmed after it.
- **Refunds** need the same: a `submitted` state for an unknown result after a timeout, webhook
  confirmation, and reconciliation. Retrying with the same provider idempotency key, as manual
  recovery already does, stays essential.
- **Email** needs a real provider, a verified sending domain (SPF, DKIM, DMARC), bounce and
  complaint webhooks, and the provider's own idempotency where available.
- **FX:** Frankfurter has no SLA. Use a contracted rate provider, or require explicit prices in
  both currencies and drop conversion.

### Data and reliability

- **Managed PostgreSQL** with a standby, point-in-time recovery and a tested restore. It holds the
  business data and the queue, so it is the single critical dependency.
- **Alerting** on: failed notifications and refund requests, queue depth and oldest job age, the
  overdue sweep expiring orders (a sign that delayed jobs are being lost), 5xx rate, `FX_UNAVAILABLE`,
  and database connections against `max_connections`.
- **Load testing** of contention on popular products and of payment against expiration, at the
  expected peak, to size pools and instance counts.

## P1: required for operating at scale

- **Deployment pipeline.** Build each image once, scan it, push it to a registry, run the migration
  job, then roll out the API and workers. GitHub Actions already defines the quality gates, but a
  run has not been observed for this submission.
- **Zero-downtime schema changes:** expand-and-contract migrations, and the deployment order for
  raised job payload versions in [ADR 0002](adr/0002-pg-boss-instead-of-redis.md) (workers before
  producers).
- **Worker groups.** One worker process registers every handler, and each polls one job at a time.
  Add configuration to choose handlers and concurrency per deployment, so expiration runs apart
  from provider calls.
- **Connection pooling:** PgBouncer in transaction mode once `API × 12 + worker × 9` approaches
  `max_connections`.
- **Retention jobs.** Idempotency records are kept indefinitely; they need a TTL and a cleanup job.
  pg-boss deletes jobs after 30 days. Business records are never deleted.
- **Metrics.** Traces and logs exist; request rate, latency, queue and business metrics (orders
  created, paid, expired, refunded) do not.
- **Infrastructure as code** for the database, platform, secrets, network and edge.
- **Staging** with provider sandboxes, and production-like data volumes for migrations.

## P2: business follow-ups

- **Tax:** only standard GB and IE VAT is modelled. Reduced rates, other countries and invoices need
  a tax engine or provider.
- **Integration with the customer and product modules.** Customers and products are seeded copies.
  In production they belong to the existing modules, and the orders module needs an agreed
  contract for reading them and for stock and statistics updates.
- **Inventory** is not reserved between order and payment (an approved policy). Reservations may
  be wanted once real stock contention is known.
- **Order management features** such as search by date, exports and notes.
- **Accessibility:** the app is keyboard and screen-reader aware and tested on desktop and mobile
  viewports, but it has not had an audit with assistive technology users.
