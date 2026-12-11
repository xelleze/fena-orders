# ADR 0011: Web app

- Status: accepted (Prompt 008; server clock added in Prompt 009)
- Date: 2026-12-11

## Context

The assessment needs a storefront (browse, order, pay, review) and order management (list,
details, statuses, actions) that work on phones and desktops. The backend already decides every
price, status and allowed action. The browser can lose a response, run with a wrong clock, or be
closed at any time.

## Decision

### One app, two areas

- **Storefront:** `/` catalogue, `/cart`, `/checkout`, `/orders/:id` (payment, confirmation, expiry,
  refund).
- **Order management:** `/manage/orders` and `/manage/orders/:id`, a separate layout in the same
  React app. It is a local demonstration and is not access-controlled (CUS-05).
- **Stack:** React 19, TanStack Router (file routes), TanStack Query, TanStack Form, Base UI
  primitives and Tailwind. The API client is Eden Treaty, typed from the API itself;
  `apps/web/src/api/contract.check.ts` breaks the typecheck when the contract drifts.

### The server is the authority

- Prices, totals, VAT, deadlines, statuses and `availableActions` are shown exactly as the API
  returns them. Nothing financial is computed in the browser or updated optimistically.
- **Reconfirmation:** if the price changed between preview and order (`CHECKOUT_CHANGED`), the
  checkout shows the old and new totals and asks again.
- **Countdown:** `GET /orders/:id` returns `serverTime`, the database time at which the status was
  decided. The browser measures its clock's offset from it, so the countdown matches the server's
  deadline even when the device clock is wrong. When it reaches zero, the page reads the order
  again; the server decides whether it has expired. Payment is refused at the deadline whatever
  the browser shows.

### Idempotency in the browser

- Each intended order, payment or refund gets a new `Idempotency-Key`, bound to the exact request.
- A transport failure or a 5xx keeps the key. The request is retried twice automatically, and again
  with the same key when the user retries, so the server replays the first outcome instead of
  acting twice. Any definitive answer (2xx, 4xx) ends the key.
- A different request, such as another simulated payment outcome or a changed cart, gets a new
  key. The server's state guards make that safe: a second payment of a paid order is 409
  `ORDER_NOT_PAYABLE`, a second refund 409 `REFUND_IN_PROGRESS`.
- Manual retries of a failed email or refund need no key: the server accepts a retry only while the
  row is `failed`, so a repeat is a harmless 409.
- Buttons are disabled while their request is in flight.

### Live updates

TanStack Query polls instead of using a push channel:

- **Order pages:** every 2 s while a refund or email is in progress, slowing to 10 s after a minute,
  and stopping when nothing is in progress. A pending payment is read every 15 s, and again just
  after its deadline.
- **Order list:** every 5 s while it shows a pending order or an active refund.

### State and privacy

- **Cart:** `localStorage` (`orders.cart`, versioned) holds product ids and quantities only. Prices
  are always fetched.
- **Customer email:** kept in page memory for the checkout only, never stored.

### Layout and accessibility

- One responsive layout for phones and desktops. Playwright runs every journey on Desktop Chrome
  and a Pixel 7 viewport (QA-02).
- Semantic landmarks and headings, labelled regions, `role="timer"` and `role="status"` for live
  information, visible focus, and dialogs that trap focus (Base UI).

## Consequences

- Polling costs a request every few seconds per open order page, and only while something is in
  progress. Server-sent events would be the next step at scale.
- The clock offset is measured from response arrival, so it is off by up to the request's latency,
  well under a second.
- A lost order-creation response followed by a changed cart can leave an unpaid order behind. It
  expires after ten minutes and reserves nothing.
