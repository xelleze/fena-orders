import { randomUUID } from "node:crypto";
import { runIdempotently, type Execution } from "@orders/application/idempotency";
import type { TX } from "@orders/db";
import { customers } from "@orders/db/schema";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMigratedDatabase } from "../support/api";

function writeCustomerThen(id: string, execution: Execution) {
    return async (tx: TX) => {
        await tx.insert(customers).values({
            id,
            name: "Rollback probe",
            email: `${id}@example.com`,
            deliveryCountry: "GB",
            orderCurrency: "GBP",
        });
        return execution;
    };
}

describe("runIdempotently", () => {
    let fixtures: Awaited<ReturnType<typeof createMigratedDatabase>>;

    beforeAll(async () => {
        fixtures = await createMigratedDatabase("idempotency");
    });

    afterAll(async () => {
        await fixtures?.drop();
    });

    async function customerExists(id: string) {
        const rows = await fixtures.database.db.select().from(customers).where(eq(customers.id, id));
        return rows.length === 1;
    }

    it("undoes the business writes of a rejection but stores and replays its response", async () => {
        const scope = { operation: "test.reject", key: randomUUID(), requestHash: "a" };
        const id = `cus-${randomUUID()}`;
        let runs = 0;
        const steps = {
            prepare: () => Promise.resolve(null),
            execute: (tx: TX) => {
                runs += 1;
                return writeCustomerThen(id, { response: { status: 409, body: { code: "X" } }, commit: false })(tx);
            },
        };

        const first = await runIdempotently(fixtures.database.db, scope, steps);
        const again = await runIdempotently(fixtures.database.db, scope, steps);

        expect(first).toEqual({ ok: true, value: { response: { status: 409, body: { code: "X" } }, replayed: false } });
        expect(again.ok && again.value.replayed).toBe(true);
        expect(runs).toBe(1);
        expect(await customerExists(id)).toBe(false);
    });

    it("stores nothing for a 5xx outcome, so the same key runs again", async () => {
        const scope = { operation: "test.unavailable", key: randomUUID(), requestHash: "a" };
        const id = `cus-${randomUUID()}`;
        const unavailable = await runIdempotently(fixtures.database.db, scope, {
            prepare: () => Promise.resolve(null),
            execute: writeCustomerThen(id, { response: { status: 503, body: {} }, commit: true }),
        });
        const retried = await runIdempotently(fixtures.database.db, scope, {
            prepare: () => Promise.resolve(null),
            execute: writeCustomerThen(id, { response: { status: 201, body: { id } }, commit: true }),
        });

        expect(unavailable.ok && unavailable.value.response.status).toBe(503);
        expect(retried).toEqual({ ok: true, value: { response: { status: 201, body: { id } }, replayed: false } });
        expect(await customerExists(id)).toBe(true);
    });
});
