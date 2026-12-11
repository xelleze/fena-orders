import { randomUUID } from "node:crypto";
import { createDatabase, type Database } from "@orders/db";
import { inTransaction } from "@orders/db/transaction";
import { Result } from "@orders/errors";
import {
    createQueueClient,
    defineQueue,
    enqueue,
    type PayloadOf,
    type QueueClient,
    type QueueDefinition,
} from "@orders/queue";
import { createLogger } from "@orders/telemetry";
import { startWorker, type JobHandler, type Worker } from "@orders/worker";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createIsolatedQueue, deleteQueues, samplePayload, TestPayload } from "../support/queues";
import { countConnections, TEST_DATABASE_URL } from "../support/test-database";
import { waitFor } from "../support/wait";

type IsolatedQueue = Awaited<ReturnType<typeof createIsolatedQueue>>;
type Received = { payload: PayloadOf<IsolatedQueue>; jobId: string; at: number };

function recordingHandler(queue: IsolatedQueue, received: Received[]): JobHandler {
    const handler: JobHandler<IsolatedQueue> = {
        queue,
        handle(payload, { job }) {
            received.push({ payload, jobId: job.id, at: Date.now() });
            return Promise.resolve({ handled: payload.reference });
        },
    };
    return handler as JobHandler;
}

describe("worker", () => {
    let database: Database;
    let producer: QueueClient;
    const queues: QueueDefinition[] = [];
    const workers: Worker[] = [];
    const silent = createLogger({ service: "orders-test-worker", level: "silent" });

    beforeAll(async () => {
        database = createDatabase({
            connectionString: TEST_DATABASE_URL,
            maxConnections: 2,
            applicationName: "orders-test-app",
        });
        producer = createQueueClient({
            connectionString: TEST_DATABASE_URL,
            applicationName: "orders-test-producer",
            maxConnections: 2,
            role: "producer",
        });
        await producer.start();
    });

    afterEach(async () => {
        await Promise.all(workers.splice(0).map((worker) => worker.stop()));
        await deleteQueues(producer, queues);
    });

    afterAll(async () => {
        await producer.stop({ graceful: false });
        await database.close();
    });

    async function isolatedQueue() {
        const queue = await createIsolatedQueue(producer);
        queues.push(queue);
        return queue;
    }

    async function launchWorker(handlers: JobHandler[], applicationName = `orders-test-worker-${randomUUID()}`) {
        const worker = await startWorker({
            connectionString: TEST_DATABASE_URL,
            applicationName,
            databasePoolMax: 2,
            queuePoolMax: 2,
            handlers,
            logger: silent,
            pollingIntervalSeconds: 0.5,
            shutdownTimeoutMs: 5_000,
        });
        workers.push(worker);
        return worker;
    }

    async function commitJob(
        queue: IsolatedQueue,
        payload: PayloadOf<IsolatedQueue>,
        options?: Parameters<typeof enqueue>[4],
    ) {
        const result = await inTransaction(database.db, async (tx) =>
            Result.ok(await enqueue(producer, tx, queue, payload, options)),
        );
        if (!result.ok) throw result.error;
        return result.value;
    }

    function jobState(queue: IsolatedQueue, jobId: string) {
        return producer.getJobById(queue.name, jobId);
    }

    it("preserves the job payload through enqueue and consumption", async () => {
        const queue = await isolatedQueue();
        const received: Received[] = [];
        await launchWorker([recordingHandler(queue, received)]);
        const payload = samplePayload();

        const jobId = await commitJob(queue, payload);
        await waitFor(() => received.length === 1, { description: "the job to be handled" });

        expect(received[0]).toMatchObject({ jobId, payload });
        const job = await waitFor(
            async () => {
                const current = await jobState(queue, jobId);
                return current?.state === "completed" && current;
            },
            { description: "the job to complete" },
        );
        expect(job).toMatchObject({
            data: { version: 1, payload },
            output: { handled: payload.reference },
        });
    });

    it("does not process a delayed job before its scheduled time", async () => {
        const queue = await isolatedQueue();
        const received: Received[] = [];
        await launchWorker([recordingHandler(queue, received)]);

        const jobId = await commitJob(queue, samplePayload(), { startAfter: 2 });
        const queued = await jobState(queue, jobId);
        expect(queued?.state).toBe("created");

        const job = await waitFor(
            async () => {
                const current = await jobState(queue, jobId);
                return current?.state === "completed" && current;
            },
            { description: "the delayed job to complete" },
        );

        expect(received).toHaveLength(1);
        expect(job.startedOn.getTime()).toBeGreaterThanOrEqual(job.startAfter.getTime());
        expect(job.startAfter.getTime() - job.createdOn.getTime()).toBeGreaterThanOrEqual(1_900);
    });

    it("processes committed jobs in an independent worker instance", async () => {
        const queue = await isolatedQueue();
        const received: Received[] = [];
        const payloads = [samplePayload(), samplePayload(), samplePayload()];

        const jobIds = await Promise.all(payloads.map((payload) => commitJob(queue, payload)));
        await launchWorker([recordingHandler(queue, received)]);

        await waitFor(() => received.length === payloads.length, {
            description: "every job to be handled",
        });
        expect(received.map((entry) => entry.jobId).toSorted()).toEqual(jobIds.toSorted());
        await Promise.all(
            jobIds.map((jobId) =>
                waitFor(async () => (await jobState(queue, jobId))?.state === "completed", {
                    description: `job ${jobId} to complete`,
                }),
            ),
        );
    });

    it("processes a job committed while no consumer was running after the consumer restarts", async () => {
        const queue = await isolatedQueue();
        const received: Received[] = [];

        const first = await launchWorker([recordingHandler(queue, received)]);
        await first.stop();

        const payload = samplePayload();
        const jobId = await commitJob(queue, payload);
        expect((await jobState(queue, jobId))?.state).toBe("created");
        expect(received).toHaveLength(0);

        await launchWorker([recordingHandler(queue, received)]);
        await waitFor(() => received.length === 1, { description: "the restarted worker to handle the job" });
        expect(received[0]).toMatchObject({ jobId, payload });
    });

    it("closes every database connection it opened when stopped", async () => {
        const queue = await isolatedQueue();
        const applicationName = `orders-test-worker-${randomUUID()}`;
        const worker = await launchWorker([recordingHandler(queue, [])], applicationName);

        expect(await countConnections(database.pool, applicationName)).toBeGreaterThan(0);

        await worker.stop();
        await worker.stop();

        await waitFor(async () => (await countConnections(database.pool, applicationName)) === 0, {
            description: "the worker's connections to close",
        });
    });

    it("bounds a graceful stop by its timeout when a handler never settles", async () => {
        const queue = await isolatedQueue();
        const applicationName = `orders-test-worker-${randomUUID()}`;
        let started = false;
        const hanging: JobHandler<IsolatedQueue> = {
            queue,
            handle() {
                started = true;
                return new Promise(() => {});
            },
        };
        const worker = await startWorker({
            connectionString: TEST_DATABASE_URL,
            applicationName,
            databasePoolMax: 2,
            queuePoolMax: 2,
            handlers: [hanging as JobHandler],
            logger: silent,
            pollingIntervalSeconds: 0.5,
            shutdownTimeoutMs: 1_000,
        });
        workers.push(worker);

        await commitJob(queue, samplePayload());
        await waitFor(() => started, { description: "the handler to start" });

        const stopStartedAt = Date.now();
        await worker.stop();
        const stopDurationMs = Date.now() - stopStartedAt;

        expect(stopDurationMs).toBeGreaterThanOrEqual(900);
        expect(stopDurationMs).toBeLessThan(5_000);
        await waitFor(async () => (await countConnections(database.pool, applicationName)) === 0, {
            description: "the worker's connections to close after the timeout",
        });
    });

    it("refuses to start and releases its connections when a queue was never provisioned", async () => {
        const applicationName = `orders-test-worker-${randomUUID()}`;
        const unprovisioned = defineQueue({
            name: `test.unprovisioned.${randomUUID()}`,
            version: 1,
            payload: TestPayload,
            options: {},
        });
        const handler: JobHandler<typeof unprovisioned> = { queue: unprovisioned, handle: () => Promise.resolve() };

        await expect(
            startWorker({
                connectionString: TEST_DATABASE_URL,
                applicationName,
                databasePoolMax: 2,
                queuePoolMax: 2,
                handlers: [handler as JobHandler],
                logger: silent,
            }),
        ).rejects.toThrow(unprovisioned.name);
        expect(await countConnections(database.pool, applicationName)).toBe(0);
    });
});
