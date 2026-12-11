# ADR 0001: Node.js runtime, Bun as tooling

- Status: accepted
- Date: 2026-12-11

## Context

The assessment requires the backend to run on Node.js and TypeScript. The repository started from
a Bun-runtime foundation (Bun SQL, `bun --watch`, `bun build --target bun`).

## Decision

- API and worker run on **Node.js 22.12+** (`engines.node`; pg-boss needs 22.12+).
- **Bun is only the package manager, workspace tool and script runner** (`bun install`, `bun run`).
- Elysia stays, running through its official Node adapter (`@elysia/node`). Eden Treaty is unchanged.
- PostgreSQL access uses node-postgres (`pg`), the driver pg-boss also uses.
- Development runs TypeScript with `tsx`; production runs a `tsdown` bundle with `node`.

## Evidence

- `tests/unit/runtime.test.ts` asserts the test process is Node.js, not Bun.
- The API (`node dist/server.mjs`) and worker (`node dist/main.mjs`) bundles were started under
  Node.js 22.18 and served `/health` and consumed jobs against PostgreSQL 18.
- A search of `apps/` and `packages/` finds no `bun` imports, `Bun.*` globals or Bun SQL.

## Consequences

- Elysia's Node adapter is a release candidate, like Elysia 2 itself, and sees less use than the
  Bun path. The routing, CORS, lifecycle hooks, error handling, OpenTelemetry plugin and Eden client
  we rely on were exercised on Node.js. This is an accepted risk; Hono is the fallback.
- Production bundles inline workspace packages and the third-party dependencies those packages
  declare, because Bun's isolated install doesn't make them resolvable from the app.
