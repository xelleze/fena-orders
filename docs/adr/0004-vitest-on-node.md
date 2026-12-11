# ADR 0004: Vitest on Node.js for tests

- Status: accepted
- Date: 2026-12-11

## Decision

- **Vitest 5**, run on Node.js, so tests exercise the runtime we ship. Bun's test runner would run
  the code on Bun.
- Two projects in `vitest.config.ts`: `unit` (`*.test.ts`, colocated or in `tests/unit`) and
  `integration` (`tests/integration/*.int.test.ts`).
- Integration tests use **real PostgreSQL and pg-boss**, never mocks, for transactional and
  worker guarantees.
- **Risk-based coverage** (round 8):
  - Tests target money, concurrency, persistence and failure paths.
  - Concurrency is verified against real PostgreSQL.
  - There is no global coverage percentage.
  - Mutation spot checks confirm that key tests fail when the rule they guard is broken.
- **End-to-end** (later prompt): Playwright with Chromium, in desktop and mobile configurations.

## Isolation and safety

- A dedicated database (`TEST_DATABASE_URL`, default `orders_test`). Global setup creates it if
  missing, applies Drizzle migrations, provisions pg-boss and creates a test-only fixture table.
- Destructive helpers refuse any database whose name doesn't end in `_test`, before opening a
  connection (`tests/unit/test-database-guard.test.ts`).
- Each test uses its own uniquely named queue and deletes it afterwards; fixture rows are truncated
  before each test. Integration files run serially.
- Waiting uses bounded polling (`waitFor`) instead of fixed sleeps.
