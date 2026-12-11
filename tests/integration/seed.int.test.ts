import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabase, type Database } from "@orders/db";
import { coupons, customers, orders, paymentAttempts, products } from "@orders/db/schema";
import { readSeedSource, SYNTHETIC_SEED_DIRECTORY } from "@orders/db/seed";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { insert } from "../support/business";
import { spawnService, waitForExit, WORKER_DIRECTORY } from "../support/processes";
import { createScratchDatabase } from "../support/test-database";

async function runProcess(entry: string, env: Record<string, string>) {
    const service = spawnService(WORKER_DIRECTORY, entry, env);
    const { code } = await waitForExit(service, 60_000);
    return { code, logs: service.logs, stderr: service.stderr.join("") };
}

describe("seed command", () => {
    let connectionString: string;
    let database: Database;
    const cleanups: (() => Promise<void>)[] = [];

    beforeEach(async () => {
        const scratch = await createScratchDatabase("seed");
        cleanups.push(scratch.drop);
        connectionString = scratch.connectionString;

        const migration = await runProcess("src/migrate.ts", { DATABASE_URL: connectionString });
        expect(migration.code, migration.stderr).toBe(0);

        database = createDatabase({ connectionString, maxConnections: 2, applicationName: "orders-test-seed" });
        cleanups.push(() => database.close());
    });

    afterEach(async () => {
        for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
    });

    const seed = (env: Record<string, string> = {}) =>
        runProcess("src/seed.ts", { DATABASE_URL: connectionString, ...env });

    async function snapshot() {
        return {
            customers: await database.db.select().from(customers).orderBy(customers.id),
            products: await database.db.select().from(products).orderBy(products.id),
            coupons: await database.db.select().from(coupons).orderBy(coupons.codeNormalized),
            orders: await database.db.select().from(orders).orderBy(orders.id),
            payments: await database.db.select().from(paymentAttempts).orderBy(paymentAttempts.id),
        };
    }

    async function rowCounts() {
        const { rows } = await database.pool.query<{ customers: string; products: string; coupons: string }>(
            `SELECT (SELECT count(*) FROM customers) AS customers,
                    (SELECT count(*) FROM products) AS products,
                    (SELECT count(*) FROM coupons) AS coupons`,
        );
        return rows[0];
    }

    it("inserts the synthetic catalogue once and never resets mutable data on later runs", async () => {
        const source = await readSeedSource(SYNTHETIC_SEED_DIRECTORY);
        const first = await seed();
        expect(first.code, first.stderr).toBe(0);
        const applied = first.logs.find((line) => line.msg === "seed applied");
        expect(applied).toMatchObject({
            synthetic: true,
            customers: { inserted: (source.customers as unknown[]).length, existing: 0 },
            products: { inserted: (source.products as unknown[]).length, existing: 0 },
        });

        const [customer] = await database.db.select().from(customers).where(eq(customers.id, "syn-cus-001"));
        const [product] = await database.db.select().from(products).where(eq(products.id, "syn-prd-001"));
        if (!customer || !product) throw new Error("synthetic records were not seeded");

        await database.db
            .update(products)
            .set({ inStock: sql`${products.inStock} - 2` })
            .where(eq(products.id, product.id));
        await database.db
            .update(customers)
            .set({ completedOrdersCount: customer.completedOrdersCount + 1, name: "Renamed by the application" })
            .where(eq(customers.id, customer.id));
        await database.db.transaction(async (tx) => {
            const order = await insert.order(tx, customer);
            await insert.payment(tx, order, "succeeded");
        });
        const before = await snapshot();

        const second = await seed();
        expect(second.code, second.stderr).toBe(0);
        expect(second.logs.find((line) => line.msg === "seed applied")).toMatchObject({
            customers: { inserted: 0, existing: before.customers.length },
            products: { inserted: 0, existing: before.products.length },
            coupons: { inserted: 0, existing: before.coupons.length },
        });

        const after = await snapshot();
        expect(after).toEqual(before);
        expect(after.products.find((row) => row.id === product.id)?.inStock).toBe(product.inStock - 2);
        expect(after.customers.find((row) => row.id === customer.id)?.name).toBe("Renamed by the application");
        expect(after.orders).toHaveLength(1);
        expect(after.payments).toHaveLength(1);
    });

    it("refuses to seed when a coupon code already exists with a different definition", async () => {
        await database.db.insert(coupons).values({ code: "welcome10", discountRateBps: 2_500 });

        const run = await seed();

        expect(run.code).toBe(1);
        expect(run.logs.find((line) => line.msg === "seed failed; nothing was written")).toMatchObject({
            problems: [{ record: "coupon WELCOME10", message: "differs from the coupon already in the database" }],
        });
        expect(await rowCounts()).toEqual({ customers: "0", products: "0", coupons: "1" });
    });

    it("refuses to seed when a seed email collides with an existing customer", async () => {
        await database.db.insert(customers).values({
            id: "existing-customer",
            name: "Existing",
            email: "AVA.THOMPSON@example.com",
            deliveryCountry: "GB",
            orderCurrency: "GBP",
        });

        const run = await seed();

        expect(run.code).toBe(1);
        expect(run.logs.find((line) => line.msg === "seed failed; nothing was written")).toMatchObject({
            err: { constraint: "customers_email_normalized_key" },
        });
        expect(await rowCounts()).toEqual({ customers: "1", products: "0", coupons: "0" });
    });

    it("rejects invalid seed files before touching the database", async () => {
        const directory = await mkdtemp(join(tmpdir(), "orders-seed-"));
        cleanups.push(() => rm(directory, { recursive: true, force: true }));
        const source = await readSeedSource(SYNTHETIC_SEED_DIRECTORY);
        const [first, second] = source.customers as Record<string, unknown>[];
        await writeFile(
            join(directory, "customers.json"),
            JSON.stringify([first, { ...second, email: String(first?.email).toUpperCase() }]),
        );
        await writeFile(join(directory, "products.json"), JSON.stringify(source.products));

        const run = await seed({ SEED_DATA_DIR: directory });

        expect(run.code).toBe(1);
        expect(run.logs.find((line) => line.msg === "seed data rejected; nothing was written")).toMatchObject({
            problems: [{ message: expect.stringContaining("email collides") }],
        });
        expect(await rowCounts()).toEqual({ customers: "0", products: "0", coupons: "0" });
    });
});
