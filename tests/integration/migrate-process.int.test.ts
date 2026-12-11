import { createDatabase, type Database } from "@orders/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnService, waitForExit, WORKER_DIRECTORY } from "../support/processes";
import { countConnections, TEST_DATABASE_URL } from "../support/test-database";

async function runMigration(connectionString: string) {
    const migration = spawnService(WORKER_DIRECTORY, "src/migrate.ts", { DATABASE_URL: connectionString });
    const { code } = await waitForExit(migration, 30_000);
    return { code, messages: migration.logs.map((line) => line.msg), stderr: migration.stderr.join("") };
}

describe("migration process", () => {
    let database: Database;

    beforeAll(() => {
        database = createDatabase({
            connectionString: TEST_DATABASE_URL,
            maxConnections: 1,
            applicationName: "orders-test-app",
        });
    });

    afterAll(async () => {
        await database.close();
    });

    async function schemaState() {
        const journal = await database.pool.query<{ count: string }>(
            "SELECT count(*) FROM drizzle.__drizzle_migrations",
        );
        const queues = await database.pool.query(
            `SELECT name, policy, retry_limit, retry_delay, retry_backoff, retry_delay_max, expire_seconds,
                    retention_seconds, deletion_seconds, dead_letter, created_on
             FROM pgboss.queue ORDER BY name`,
        );
        const version = await database.pool.query<{ version: number }>("SELECT version FROM pgboss.version");
        return { migrations: journal.rows[0]?.count, queues: queues.rows, version: version.rows[0]?.version };
    }

    it("can be run repeatedly without changing the schema or queues", async () => {
        const before = await schemaState();

        const first = await runMigration(TEST_DATABASE_URL);
        const second = await runMigration(TEST_DATABASE_URL);

        for (const run of [first, second]) {
            expect(run.code, run.stderr).toBe(0);
            expect(run.messages).toEqual(["database migrations applied", "queues provisioned"]);
        }
        expect(await schemaState()).toEqual(before);
        expect(await countConnections(database.pool, "orders-migrator")).toBe(0);
        expect(await countConnections(database.pool, "orders-queue-migrator")).toBe(0);
    });

    it("exits non-zero when the database cannot be migrated", async () => {
        const missing = new URL(TEST_DATABASE_URL);
        missing.pathname = "/orders_missing_test";

        const run = await runMigration(missing.toString());

        expect(run.code).toBe(1);
        expect(run.messages).toEqual(["migration failed"]);
    });
});
