import { Pool } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { assertTestDatabase, NonTestDatabaseError, resetTestData } from "../support/test-database";

describe("destructive test cleanup guard", () => {
    const pools: Pool[] = [];

    afterEach(async () => {
        await Promise.all(pools.splice(0).map((pool) => pool.end()));
    });

    it.each([
        "postgres://dev:dev@localhost:5432/orders_db",
        "postgres://dev:dev@db.example.com:5432/orders",
        "postgres://dev:dev@localhost:5432/orders_test_backup",
    ])("refuses %s", (connectionString) => {
        expect(() => assertTestDatabase(connectionString)).toThrow(NonTestDatabaseError);
    });

    it("accepts a database whose name ends with _test", () => {
        expect(() => assertTestDatabase("postgres://dev:dev@localhost:5432/orders_test")).not.toThrow();
    });

    it("refuses to clean a non-test database before opening any connection", async () => {
        const pool = new Pool({ connectionString: "postgres://dev:dev@localhost:5432/orders_db" });
        pools.push(pool);

        await expect(resetTestData(pool)).rejects.toThrow(NonTestDatabaseError);
        expect(pool.totalCount).toBe(0);
    });
});
