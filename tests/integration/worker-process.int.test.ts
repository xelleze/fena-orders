import { createDatabase, type Database } from "@orders/db";
import { inTransaction } from "@orders/db/transaction";
import { Result } from "@orders/errors";
import { createQueueClient, diagnosticPingQueue, enqueue, type QueueClient } from "@orders/queue";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
    killIfRunning,
    requestShutdown,
    SHUTDOWN_METHODS,
    spawnService,
    waitForExit,
    waitForLog,
    WORKER_DIRECTORY,
    type ServiceProcess,
    type ShutdownMethod,
} from "../support/processes";
import { countConnections, TEST_DATABASE_URL } from "../support/test-database";
import { waitFor } from "../support/wait";

const WORKER_APPLICATION_NAME = "orders-worker";

const [GRACEFUL_SHUTDOWN = "SIGTERM"] = SHUTDOWN_METHODS;

describe("worker process", () => {
    let database: Database;
    let producer: QueueClient;
    const running: ServiceProcess[] = [];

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

    afterEach(() => {
        for (const service of running.splice(0)) killIfRunning(service);
    });

    afterAll(async () => {
        await producer.stop({ graceful: false });
        await database.close();
    });

    function spawnWorker(env?: Record<string, string>) {
        const worker = spawnService(WORKER_DIRECTORY, "src/main.ts", {
            DATABASE_URL: TEST_DATABASE_URL,
            DATABASE_POOL_MAX: "2",
            QUEUE_POOL_MAX: "2",
            LOG_LEVEL: "info",
            ...(env ?? { NODE_ENV: "test" }),
        });
        running.push(worker);
        return worker;
    }

    async function startWorkerProcess(env?: Record<string, string>) {
        const worker = spawnWorker(env);
        await waitForLog(worker, "worker started");
        return worker;
    }

    it("starts in production mode without any telemetry credentials", async () => {
        const worker = await startWorkerProcess({ NODE_ENV: "production" });
        expect(worker.logs).toContainEqual(
            expect.objectContaining({ msg: "trace export configured", traceExporter: "none" }),
        );
        await stopAndExpectCleanExit(worker, GRACEFUL_SHUTDOWN);
    });

    it("refuses to start with trace export enabled and no token", async () => {
        const worker = spawnWorker({ NODE_ENV: "production", TRACE_EXPORTER: "axiom" });
        const { code } = await waitForExit(worker, 20_000);
        expect(code).toBe(1);
        expect(worker.stderr.join("")).toContain("AXIOM_TOKEN");
        expect(worker.logs.map((line) => line.msg)).not.toContain("worker started");
    });

    async function commitPing(message: string) {
        const payload = { message, sentAt: new Date().toISOString() };
        const result = await inTransaction(database.db, async (tx) =>
            Result.ok(await enqueue(producer, tx, diagnosticPingQueue, payload)),
        );
        if (!result.ok) throw result.error;
        return { jobId: result.value, payload };
    }

    function completedJob(jobId: string) {
        return waitFor(
            async () => {
                const [job] = await producer.findJobs(diagnosticPingQueue.name, { id: jobId });
                return job?.state === "completed" && job;
            },
            { description: `job ${jobId} to complete` },
        );
    }

    async function stopAndExpectCleanExit(worker: ServiceProcess, method: ShutdownMethod) {
        requestShutdown(worker, method);
        const { code, signal } = await waitForExit(worker, 20_000);

        expect({ code, signal }).toEqual({ code: 0, signal: null });
        expect(worker.logs).toContainEqual(expect.objectContaining({ msg: "shutdown requested", reason: method }));
        expect(worker.logs.map((line) => line.msg)).toEqual(
            expect.arrayContaining(["worker stopping", "worker stopped"]),
        );
        await waitFor(async () => (await countConnections(database.pool, WORKER_APPLICATION_NAME)) === 0, {
            description: "the worker process's database and queue connections to close",
        });
    }

    it.each(SHUTDOWN_METHODS)(
        "consumes a committed job with tracing, then shuts down cleanly on %s",
        async (method) => {
            const worker = await startWorkerProcess();

            const { jobId, payload } = await commitPing(`shutdown via ${method}`);
            const job = await completedJob(jobId);
            expect(job.output).toMatchObject({ echo: payload });

            const completedLog = worker.logs.find((line) => line.msg === "job completed" && line.jobId === jobId);
            expect(completedLog).toMatchObject({
                service: "orders-worker",
                queue: diagnosticPingQueue.name,
                trace_id: expect.stringMatching(/^[0-9a-f]{32}$/u),
                span_id: expect.stringMatching(/^[0-9a-f]{16}$/u),
            });
            expect(JSON.stringify(worker.logs)).not.toContain(TEST_DATABASE_URL);

            expect(await countConnections(database.pool, `${WORKER_APPLICATION_NAME}:queue`)).toBeGreaterThan(0);
            await stopAndExpectCleanExit(worker, method);
        },
    );

    it("processes a job committed while no worker process was running once a new process starts", async () => {
        const [method = "SIGTERM"] = SHUTDOWN_METHODS;
        const first = await startWorkerProcess();
        await stopAndExpectCleanExit(first, method);

        const { jobId, payload } = await commitPing("committed while stopped");
        const [queued] = await producer.findJobs(diagnosticPingQueue.name, { id: jobId });
        expect(queued?.state).toBe("created");

        const second = await startWorkerProcess();
        const job = await completedJob(jobId);
        expect(job.output).toMatchObject({ echo: payload });

        await stopAndExpectCleanExit(second, method);
    });
});
