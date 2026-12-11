import { createDatabase, type Database } from "@orders/db";
import { inTransaction } from "@orders/db/transaction";
import { AppError, ErrorCode, Result } from "@orders/errors";
import { createQueueClient, defineQueue, enqueue, type QueueClient, type QueueDefinition } from "@orders/queue";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testFixture } from "../support/fixtures";
import { createIsolatedQueue, deleteQueues, samplePayload, TestPayload } from "../support/queues";
import { resetTestData, TEST_DATABASE_URL } from "../support/test-database";

describe("transactional enqueue", () => {
    let database: Database;
    let producer: QueueClient;
    let observer: Pool;
    const queues: QueueDefinition[] = [];

    beforeAll(async () => {
        database = createDatabase({
            connectionString: TEST_DATABASE_URL,
            maxConnections: 4,
            applicationName: "orders-test-app",
        });
        producer = createQueueClient({
            connectionString: TEST_DATABASE_URL,
            applicationName: "orders-test-producer",
            maxConnections: 2,
            role: "producer",
        });
        await producer.start();
        observer = new Pool({
            connectionString: TEST_DATABASE_URL,
            max: 1,
            application_name: "orders-test-observer",
        });
    });

    beforeEach(async () => {
        await resetTestData(database.pool);
    });

    afterEach(async () => {
        await deleteQueues(producer, queues);
    });

    afterAll(async () => {
        await producer.stop({ graceful: false });
        await Promise.all([database.close(), observer.end()]);
    });

    async function isolatedQueue() {
        const queue = await createIsolatedQueue(producer);
        queues.push(queue);
        return queue;
    }

    async function fixtureExists(id: string) {
        const result = await observer.query("SELECT 1 FROM test_fixture WHERE id = $1", [id]);
        return result.rowCount === 1;
    }

    async function jobCount(queueName: string) {
        const result = await observer.query<{ count: string }>("SELECT count(*) FROM pgboss.job WHERE name = $1", [
            queueName,
        ]);
        return Number(result.rows[0]?.count);
    }

    it("commits application data and the queued job atomically", async () => {
        const queue = await isolatedQueue();
        const payload = samplePayload();

        const result = await inTransaction(database.db, async (tx) => {
            await tx.insert(testFixture).values({ id: payload.reference, note: "committed" });
            const jobId = await enqueue(producer, tx, queue, payload);
            return Result.ok(jobId);
        });

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(await fixtureExists(payload.reference)).toBe(true);
        const job = await producer.getJobById(queue.name, result.value);
        expect(job).toMatchObject({ state: "created", data: { version: 1, payload } });
    });

    it("rolls back application data and the queued job together when the transaction throws", async () => {
        const queue = await isolatedQueue();
        const payload = samplePayload();

        const result = await inTransaction(database.db, async (tx) => {
            await tx.insert(testFixture).values({ id: payload.reference, note: "rolled back" });
            await enqueue(producer, tx, queue, payload);
            throw new Error("failure after enqueue");
        });

        expect(result.ok).toBe(false);
        expect(await fixtureExists(payload.reference)).toBe(false);
        expect(await jobCount(queue.name)).toBe(0);
    });

    it("does not expose an uncommitted job to another database connection", async () => {
        const queue = await isolatedQueue();
        const payload = samplePayload();
        let visibleBeforeCommit: { fixture: boolean; jobs: number; job: unknown } | undefined;

        const result = await inTransaction(database.db, async (tx) => {
            await tx.insert(testFixture).values({ id: payload.reference, note: "pending" });
            const jobId = await enqueue(producer, tx, queue, payload);
            visibleBeforeCommit = {
                fixture: await fixtureExists(payload.reference),
                jobs: await jobCount(queue.name),
                job: await producer.getJobById(queue.name, jobId),
            };
            return Result.ok(jobId);
        });

        expect(visibleBeforeCommit).toEqual({ fixture: false, jobs: 0, job: null });
        expect(result.ok).toBe(true);
        expect(await jobCount(queue.name)).toBe(1);
    });

    it("rolls back application changes when the enqueue itself fails", async () => {
        const missingQueue = defineQueue({
            name: `test.missing.${crypto.randomUUID()}`,
            version: 1,
            payload: TestPayload,
            options: {},
        });
        const payload = samplePayload();

        const result = await inTransaction(database.db, async (tx) => {
            await tx.insert(testFixture).values({ id: payload.reference, note: "orphan" });
            const jobId = await enqueue(producer, tx, missingQueue, payload);
            return Result.ok(jobId);
        });

        expect(result).toMatchObject({
            ok: false,
            error: { message: `Queue ${missingQueue.name} does not exist` },
        });
        expect(await fixtureExists(payload.reference)).toBe(false);
        expect(await jobCount(missingQueue.name)).toBe(0);
    });

    it("does not commit earlier writes when the callback returns an unsuccessful Result", async () => {
        const queue = await isolatedQueue();
        const payload = samplePayload();
        const rejection = new AppError(ErrorCode.VALIDATION, "business rule rejected the change");

        const result = await inTransaction(database.db, async (tx) => {
            await tx.insert(testFixture).values({ id: payload.reference, note: "partial" });
            await enqueue(producer, tx, queue, payload);
            return Result.err(rejection);
        });

        expect(result).toEqual({ ok: false, error: rejection });
        expect(await fixtureExists(payload.reference)).toBe(false);
        expect(await jobCount(queue.name)).toBe(0);
        const rows = await database.db.select().from(testFixture).where(eq(testFixture.id, payload.reference));
        expect(rows).toEqual([]);
    });

    it("control: a job sent outside the transaction survives its rollback", async () => {
        const queue = await isolatedQueue();
        const payload = samplePayload();

        await inTransaction(database.db, async (tx) => {
            await tx.insert(testFixture).values({ id: payload.reference, note: "control" });
            await producer.send(queue.name, payload);
            throw new Error("failure after a non-transactional send");
        });

        expect(await fixtureExists(payload.reference)).toBe(false);
        expect(await jobCount(queue.name)).toBe(1);
    });
});
