import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { createQueueClient, type QueueClient, type QueueDefinition } from "@orders/queue";
import { createLogger } from "@orders/telemetry";
import { PermanentJobError, startWorker, type JobHandler, type Worker } from "@orders/worker";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createIsolatedQueue, deleteQueues, samplePayload } from "../support/queues";
import { TEST_DATABASE_URL } from "../support/test-database";
import { waitFor } from "../support/wait";

type IsolatedQueue = Awaited<ReturnType<typeof createIsolatedQueue>>;

const RETRYING = { retryLimit: 3, retryDelay: 1, retryBackoff: false };

function countingHandler(
    queue: IsolatedQueue,
    handle: (attempt: number) => Promise<unknown> = () => Promise.resolve({ ok: true }),
) {
    const calls: number[] = [];
    const handler: JobHandler<IsolatedQueue> = {
        queue,
        handle(_payload, { job }) {
            calls.push(job.retryCount);
            return handle(calls.length);
        },
    };
    return { handler, calls };
}

describe("job failure classification", () => {
    let producer: QueueClient;
    const queues: QueueDefinition[] = [];
    const workers: Worker[] = [];
    const silent = createLogger({ service: "orders-test-worker", level: "silent" });

    beforeAll(async () => {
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
    });

    async function isolatedQueue(options: QueueDefinition["options"] = RETRYING) {
        const queue = await createIsolatedQueue(producer, options);
        queues.push(queue);
        return queue;
    }

    async function launchWorker(handler: JobHandler<IsolatedQueue>) {
        const worker = await startWorker({
            connectionString: TEST_DATABASE_URL,
            applicationName: `orders-test-worker-${randomUUID()}`,
            databasePoolMax: 2,
            queuePoolMax: 2,
            handlers: [handler as JobHandler],
            logger: silent,
            pollingIntervalSeconds: 0.5,
            shutdownTimeoutMs: 5_000,
        });
        workers.push(worker);
        return worker;
    }

    async function sendRaw(queue: IsolatedQueue, data: object) {
        const jobId = await producer.send(queue.name, data);
        if (!jobId) throw new Error("job was not created");
        return jobId;
    }

    async function findJob(queue: IsolatedQueue, jobId: string) {
        const [job] = await producer.findJobs(queue.name, { id: jobId });
        return job;
    }

    function settledJob(queue: IsolatedQueue, jobId: string, state: "completed" | "failed") {
        return waitFor(
            async () => {
                const job = await findJob(queue, jobId);
                return job?.state === state && job;
            },
            { description: `job ${jobId} to reach ${state}` },
        );
    }

    async function expectNoFurtherAttempts(queue: IsolatedQueue, jobId: string) {
        await sleep(2_500);
        const job = await findJob(queue, jobId);
        expect(job).toMatchObject({ state: "failed", retryCount: 0 });
    }

    it("fails an invalid payload terminally without retrying or calling the handler", async () => {
        const queue = await isolatedQueue();
        const { handler, calls } = countingHandler(queue);
        await launchWorker(handler);
        const leakedValue = "jane.doe@example.com";

        const jobId = await sendRaw(queue, {
            version: 1,
            payload: { ...samplePayload(), amountMinor: leakedValue },
        });
        const job = await settledJob(queue, jobId, "failed");

        expect(job.retryCount).toBe(0);
        expect(job.retryLimit).toBe(RETRYING.retryLimit);
        expect(job.output).toEqual({
            reason: "invalid_payload",
            issues: [{ path: "amountMinor", code: "domain" }],
        });
        expect(JSON.stringify(job.output)).not.toContain(leakedValue);
        await expectNoFurtherAttempts(queue, jobId);
        expect(calls).toHaveLength(0);
    });

    it("fails a job without a version envelope terminally", async () => {
        const queue = await isolatedQueue();
        const { handler, calls } = countingHandler(queue);
        await launchWorker(handler);

        const jobId = await sendRaw(queue, samplePayload());
        const job = await settledJob(queue, jobId, "failed");

        expect(job).toMatchObject({ retryCount: 0, output: { reason: "invalid_payload" } });
        expect(calls).toHaveLength(0);
    });

    it("fails an unsupported payload version terminally", async () => {
        const queue = await isolatedQueue();
        const { handler, calls } = countingHandler(queue);
        await launchWorker(handler);

        const jobId = await sendRaw(queue, { version: 2, payload: samplePayload() });
        const job = await settledJob(queue, jobId, "failed");

        expect(job.retryCount).toBe(0);
        expect(job.output).toEqual({ reason: "unsupported_version", version: 2, supportedVersion: 1 });
        await expectNoFurtherAttempts(queue, jobId);
        expect(calls).toHaveLength(0);
    });

    it("fails a job terminally when the handler reports a permanent failure", async () => {
        const queue = await isolatedQueue();
        const { handler, calls } = countingHandler(queue, () =>
            Promise.reject(new PermanentJobError("order no longer exists")),
        );
        await launchWorker(handler);

        const jobId = await sendRaw(queue, { version: 1, payload: samplePayload() });
        const job = await settledJob(queue, jobId, "failed");

        expect(job).toMatchObject({
            retryCount: 0,
            output: {
                reason: "permanent_failure",
                error: { name: "PermanentJobError", message: "order no longer exists" },
            },
        });
        await expectNoFurtherAttempts(queue, jobId);
        expect(calls).toEqual([0]);
    });

    it("retries a temporary failure according to the queue's retry policy", async () => {
        const queue = await isolatedQueue();
        const { handler, calls } = countingHandler(queue, (attempt) =>
            attempt === 1 ? Promise.reject(new Error("connection reset")) : Promise.resolve({ attempt }),
        );
        await launchWorker(handler);
        const payload = samplePayload();

        const jobId = await sendRaw(queue, { version: 1, payload });
        const job = await settledJob(queue, jobId, "completed");

        expect(calls).toEqual([0, 1]);
        expect(job).toMatchObject({ retryCount: 1, output: { attempt: 2 } });
    });

    it("fails a temporary failure once its retries are exhausted", async () => {
        const queue = await isolatedQueue({ retryLimit: 1, retryDelay: 1, retryBackoff: false });
        const { handler, calls } = countingHandler(queue, () => Promise.reject(new Error("connection reset")));
        await launchWorker(handler);

        const jobId = await sendRaw(queue, { version: 1, payload: samplePayload() });
        const job = await settledJob(queue, jobId, "failed");

        expect(calls).toEqual([0, 1]);
        expect(job).toMatchObject({
            retryCount: 1,
            output: { reason: "retryable_failure", error: { message: "connection reset" } },
        });
    });

    it("keeps a terminally failed job available for inspection after the worker stops", async () => {
        const queue = await isolatedQueue();
        const { handler } = countingHandler(queue);
        const worker = await launchWorker(handler);
        const data = { version: 2, payload: samplePayload() };

        const jobId = await sendRaw(queue, data);
        await settledJob(queue, jobId, "failed");
        await worker.stop();

        const failed = await findJob(queue, jobId);
        expect(failed).toMatchObject({
            id: jobId,
            state: "failed",
            data,
            output: { reason: "unsupported_version" },
        });
        expect(failed?.completedOn).toBeInstanceOf(Date);
    });
});
