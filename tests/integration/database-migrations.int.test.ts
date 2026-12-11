import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDatabase } from "@orders/db";
import {
    applicationQueues,
    createQueueClient,
    notificationDeliveryQueue,
    orderExpirationQueue,
    provisionQueues,
    type QueueDefinition,
    refundProcessingQueue,
    toJobData,
} from "@orders/queue";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { spawnService, waitForExit, WORKER_DIRECTORY } from "../support/processes";
import { createScratchDatabase, TEST_DATABASE_URL } from "../support/test-database";

const MIGRATIONS_DIRECTORY = fileURLToPath(new URL("../../packages/db/migrations", import.meta.url));

const BUSINESS_TABLES = [
    "coupon_redemptions",
    "coupons",
    "customers",
    "email_deliveries",
    "exchange_rates",
    "idempotency_keys",
    "notifications",
    "order_item_discounts",
    "order_items",
    "orders",
    "payment_attempts",
    "products",
    "refund_requests",
    "refunds",
];

async function runMigration(connectionString: string) {
    const migration = spawnService(WORKER_DIRECTORY, "src/migrate.ts", { DATABASE_URL: connectionString });
    const { code } = await waitForExit(migration, 60_000);
    return { code, messages: migration.logs.map((line) => line.msg), stderr: migration.stderr.join("") };
}

async function withClient<T>(connectionString: string, fn: (client: Client) => Promise<T>) {
    const client = new Client({ connectionString });
    await client.connect();
    try {
        return await fn(client);
    } finally {
        await client.end();
    }
}

function inspect(connectionString: string) {
    return withClient(connectionString, async (client) => {
        const rows = async <T extends object>(text: string) => (await client.query<T>(text)).rows;
        return {
            tables: (
                await rows<{ name: string }>(
                    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1",
                )
            ).map((row) => row.name),
            journal: (await rows<{ name: string }>("SELECT name FROM drizzle.__drizzle_migrations ORDER BY id")).map(
                (row) => row.name,
            ),
            constraints: await rows(
                `SELECT conrelid::regclass::text AS relation, conname, pg_get_constraintdef(oid) AS definition
                 FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2`,
            ),
            indexes: await rows(
                "SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1, 2",
            ),
            queues: await rows<{ name: string; deletion_seconds: number }>(
                `SELECT name, policy, retry_limit, retry_delay, retry_backoff, retry_delay_max, expire_seconds,
                        retention_seconds, deletion_seconds, dead_letter, created_on
                 FROM pgboss.queue ORDER BY name`,
            ),
            jobs: await rows("SELECT id, name, state, data, retry_count FROM pgboss.job ORDER BY id"),
            pgbossVersion: await rows("SELECT version FROM pgboss.version"),
        };
    });
}

async function expectedMigrations() {
    const entries = await readdir(MIGRATIONS_DIRECTORY, { withFileTypes: true });
    return entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .toSorted();
}

describe("database migrations", () => {
    const cleanups: (() => Promise<void>)[] = [];

    afterEach(async () => {
        for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
    });

    async function scratch(label: string) {
        const database = await createScratchDatabase(label);
        cleanups.push(database.drop);
        return database.connectionString;
    }

    it("creates the full business schema on a fresh database, and a repeated run changes nothing", async () => {
        const connectionString = await scratch("fresh");

        const first = await runMigration(connectionString);
        expect(first.code, first.stderr).toBe(0);
        const migrated = await inspect(connectionString);

        expect(migrated.tables).toEqual(BUSINESS_TABLES);
        expect(migrated.journal).toEqual(await expectedMigrations());
        expect(migrated.queues.map((queue) => queue.name)).toEqual(
            expect.arrayContaining(applicationQueues.map((queue) => queue.name)),
        );
        expect(migrated.indexes).toContainEqual(
            expect.objectContaining({
                indexname: "orders_pending_expiration_idx",
                indexdef: expect.stringMatching(
                    /ON public\.orders USING btree \(expires_at, id\) WHERE \(status = 'pending_payment'::order_status\)/u,
                ),
            }),
        );

        const second = await runMigration(connectionString);
        expect(second.code, second.stderr).toBe(0);
        expect(second.messages).toEqual(["database migrations applied", "queues provisioned"]);
        expect(await inspect(connectionString)).toEqual(migrated);
    });

    it("exits non-zero when the database cannot be migrated", async () => {
        const missing = new URL(TEST_DATABASE_URL);
        missing.pathname = "/orders_missing_test";

        const run = await runMigration(missing.toString());

        expect(run.code).toBe(1);
        expect(run.messages).toEqual(["migration failed"]);
    });

    it("upgrades a database that has only the queue schema without disturbing queued jobs", async () => {
        const connectionString = await scratch("queue-only");
        const emptyMigrations = await mkdtemp(join(tmpdir(), "orders-empty-migrations-"));
        cleanups.push(() => rm(emptyMigrations, { recursive: true, force: true }));

        const queueOnly = createDatabase({
            connectionString,
            maxConnections: 1,
            applicationName: "orders-test-queue-only",
        });
        try {
            await migrate(queueOnly.db, { migrationsFolder: emptyMigrations });
        } finally {
            await queueOnly.close();
        }
        await provisionQueues({ connectionString, queues: applicationQueues });

        const producer = createQueueClient({
            connectionString,
            applicationName: "orders-test-producer",
            maxConnections: 1,
            role: "producer",
        });
        await producer.start();
        try {
            await producer.send(orderExpirationQueue.name, toJobData(orderExpirationQueue, { orderId: randomUUID() }));
        } finally {
            await producer.stop({ graceful: false });
        }

        const before = await inspect(connectionString);
        expect(before.tables).toEqual([]);
        expect(before.journal).toEqual([]);
        expect(before.jobs).toHaveLength(1);

        const run = await runMigration(connectionString);
        expect(run.code, run.stderr).toBe(0);
        const after = await inspect(connectionString);

        expect(after.tables).toEqual(BUSINESS_TABLES);
        expect(after.journal).toEqual(await expectedMigrations());
        expect(after.jobs).toEqual(before.jobs);
        expect(after.queues).toEqual(before.queues);
        expect(after.pgbossVersion).toEqual(before.pgbossVersion);

        const fresh = await scratch("reference");
        const reference = await runMigration(fresh);
        expect(reference.code, reference.stderr).toBe(0);
        const expected = await inspect(fresh);
        expect(after.constraints).toEqual(expected.constraints);
        expect(after.indexes).toEqual(expected.indexes);
    });

    it("updates the options of queues provisioned with older settings and keeps their jobs", async () => {
        const connectionString = await scratch("queue-upgrade");
        const first = await runMigration(connectionString);
        expect(first.code, first.stderr).toBe(0);

        const previousRetention = 7 * 24 * 60 * 60;
        const previousQueues: QueueDefinition[] = [];
        for (const queue of applicationQueues) {
            const { deleteAfterSeconds } = queue.options;
            previousQueues.push(
                deleteAfterSeconds === BUSINESS_RETENTION_SECONDS
                    ? { ...queue, options: { ...queue.options, deleteAfterSeconds: previousRetention } }
                    : queue,
            );
        }
        await provisionQueues({ connectionString, queues: previousQueues });
        const producer = createQueueClient({
            connectionString,
            applicationName: "orders-test-producer",
            maxConnections: 1,
            role: "producer",
        });
        await producer.start();
        try {
            await producer.send(
                orderExpirationQueue.name,
                toJobData(orderExpirationQueue, { orderId: "0193a1b2-0000-7000-8000-000000000001" }),
                { startAfter: 600 },
            );
        } finally {
            await producer.stop({ graceful: false });
        }
        const before = await inspect(connectionString);
        expect(retentionOf(before.queues, orderExpirationQueue.name)).toBe(previousRetention);

        const upgrade = await runMigration(connectionString);
        expect(upgrade.code, upgrade.stderr).toBe(0);
        const after = await inspect(connectionString);

        for (const name of BUSINESS_QUEUES) {
            expect(retentionOf(after.queues, name)).toBe(BUSINESS_RETENTION_SECONDS);
        }
        expect(after.jobs).toEqual(before.jobs);
        expect(after.tables).toEqual(BUSINESS_TABLES);
        expect(after.journal).toEqual(before.journal);
    });
});

const BUSINESS_RETENTION_SECONDS = 30 * 24 * 60 * 60;
const BUSINESS_QUEUES = [orderExpirationQueue.name, notificationDeliveryQueue.name, refundProcessingQueue.name];

function retentionOf(queues: { name: string; deletion_seconds: number }[], name: string) {
    return queues.find((queue) => queue.name === name)?.deletion_seconds;
}
