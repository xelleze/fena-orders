# ADR 0007: API conventions

- Status: accepted (Prompt 004)
- Date: 2026-12-11

## Context

The catalogue and customer-identification endpoints are the first business APIs. Later endpoints
should follow the same layering, validation, error, pagination and serialization rules, so this ADR
records them once.

## Decision

### Layers

| Layer | Location | Owns |
|---|---|---|
| HTTP | `apps/api/src/<area>/<area>.router.ts` | Request schemas, calling one application operation, mapping its `Result` to a status |
| Application | `packages/application/<area>.ts` | Workflow: input rules, coordination, view models, serialization to the public shape |
| Domain | `packages/domain/<concept>.ts` | Pure rules with no I/O (email validity, public availability) |
| Database | `packages/db/queries/<table>.ts` | Focused typed queries that select only the columns needed, wrapped in `dbQuery` |

- **Dependency injection:** application operations take their dependencies explicitly as the first
  argument (`listProducts({ db }, input)`). Routers pass the API's single `database`. There are no
  generic repositories or service containers.
- **SQL placement:** no SQL or business rule lives in a route handler.

### Routes

- **Mounting:** each area is an Elysia instance with a `prefix`, composed in `server.ts` with
  `.use()`. The API serves routes at the root (`/products`).
- **The `/api` prefix:** the web origin exposes them under `/api`. Vite and nginx strip that prefix
  before proxying, as for `/health`.
- **Endpoints:**

  | Method and path | Purpose |
  |---|---|
  | `GET /products` | Paginated catalogue, optional `category`, `limit` and `cursor` |
  | `GET /products/:id` | One product, in the listing's representation |
  | `POST /customers/identify` | Look up a customer by email; body `{ "email": "…" }` |
  | `POST /checkout/preview` | Price a prospective order ([ADR 0008](0008-pricing-and-fx.md)) |

### Validation

- **Request schemas:** written in ArkType and attached to the route (`query`, `params`, `body`), so
  Elysia validates them through Standard Schema and Eden infers them.
- **Unknown keys:** rejected (`"+": "reject"`).
- **Business input rules:** applied again in the application layer, which reports an
  `InvalidInputError`. Examples are cursor decoding, the email rules, a blank product id and the
  coupon-code alphabet (1–64 ASCII letters, digits, `-` and `_`, ADR 0008).
- **Response schemas:** not declared. Response types come from the application's view-model types,
  which the Eden contract check pins.

### Errors

The body is always the existing `ApiError` shape, `{ "code": "…", "message": "…" }`.

| Status | Code | When |
|---|---|---|
| 200 | — | Success |
| 404 | `NOT_FOUND` | Missing record or unknown route. The message is fixed, so it can't be used to probe |
| 422 | `VALIDATION` | Schema failures, invalid JSON, application `InvalidInputError` |
| 500 | `INTERNAL` | Anything unexpected, including database errors and unrepresentable stored data. The message is fixed |
| 503 | `SERVICE_UNAVAILABLE` | Database connection failures and transient SQLSTATEs |

Prompt 005 added business-specific 422 codes and a 503 `FX_UNAVAILABLE`; ADR 0008 lists them.

- **Transient SQLSTATEs (503):** class `08`, `53300`, `57P01`–`57P03`, `40001` and `40P01`.
- **Schema-failure messages:** they name only the offending fields ("Invalid value for limit."), never
  the rejected values. Elysia's default validation body echoes the input, so it is replaced.
- **Telemetry:** validation and parse failures record field names and kinds, not messages.
- **Logging:** 500s are logged at `error` and 503s at `warn`, with the cause for diagnosis. Clients
  never see SQL, stack traces or connection details.
- **Trace header:** `x-trace-id` is on every response.

### Pagination

- **Ordering:** cursor pagination in ascending product `id` order, using the database collation. The
  primary-key index serves it.
- **Cursor:** opaque. It is the unpadded base64url of the last returned id. A cursor that isn't
  canonical base64url of non-blank UTF-8, or that is longer than 1,024 characters, gets a 422.
- **Page size:** `limit` defaults to 20 and must be an integer from 1 to 100.
- **One bounded query:** each page fetches `limit + 1` rows. `nextCursor` is `null` when no further
  row exists, so an exactly full last page doesn't produce an empty extra page.
- **Guarantee:** a client that follows `nextCursor` over an unchanged catalogue sees every product
  exactly once.
- **Concurrent changes:** products inserted while paging appear only if their id sorts after the
  cursor.

### Money

- **Wire format:** amounts cross the API as integer minor units in JSON numbers, as in
  `priceList.gbpMinor`.
- **Exactness:** the application converts the database `bigint` only when the value is within
  `Number.MIN_SAFE_INTEGER`..`Number.MAX_SAFE_INTEGER`. Otherwise the request fails with a 500
  rather than losing precision. This is a stored-data fault, never a client error.
- **Missing versus zero:** a missing price is `null`; `0` is a real price.

### Eden Treaty contract

- **Type import:** `apps/web` imports `type App` from `@orders/api` and nothing at runtime. A scan
  of the built bundle finds no backend code.
- **Contract check:** `apps/web/src/api/contract.check.ts` asserts the inferred request and response
  types exactly, with `@ts-expect-error` on invalid calls. It runs with the web typecheck, so an
  inference regression fails CI.
- **Version-specific behaviour** (Elysia 2.0.0-rc.9, Eden 2.0.0-rc.2, ArkType 3.0.6):
  - Eden infers the ArkType *input* types for query parameters, so `limit` is declared as
    `string | integer`.
  - The 422 error type is a union that also contains Elysia's built-in validation shape, although at
    runtime the API always returns `ApiError`.
  - Elysia leaves an encoded `/` (`%2F`) undecoded in path parameters while decoding `%25`. The
    product route therefore decodes its raw path segment itself.

### Customer identification

- **What it is:** a lookup, not authentication. It creates no session, cookie or token and writes
  nothing.
- **Matching:** the email is trimmed, must be valid and at most 254 characters, and is matched
  against `customers.email_normalized` with PostgreSQL's `lower()`.
- **Response:** only `name`, `deliveryCountry` and `orderCurrency`.
- **Privacy:** responses carry `Cache-Control: no-store`. The email travels only in the POST body,
  which is not logged or traced.

## Consequences

- New endpoints copy this layering and the error mapping without further design.
- Anyone who knows a customer's email can learn their name, country and currency. This is acceptable
  only for the local assessment, and production would need authentication and rate limiting.
- A 404 doesn't distinguish "unknown email" from other missing records, but a 200 does confirm that
  an email exists. Without rate limiting, the endpoint can be used to enumerate customers.
- Raising the money range beyond 2^53 − 1 would need a string wire format and a contract change.
