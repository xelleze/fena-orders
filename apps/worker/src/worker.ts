import { createDatabase, type DB } from "@orders/db";
import {
    createQueueClient,
    type PayloadOf,
    type QueueClient,
    type QueueDefinition,
    readJobData,
} from "@orders/queue";
import type { Logger } from "@orders/telemetry";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import type { Job, JobResult } from "pg-boss";

export type JobContext = {
    db: DB;
    queue: QueueClient;
    logger: Logger;
    job: Pick<Job, "id" | "name" | "retryCount">;
};

export type JobHandler<Q extends QueueDefinition = QueueDefinition> = {
    queue: Q;
    handle(payload: PayloadOf<Q>, context: JobContext): Promise<unknown>;
};

export type WorkerOptions = {
    connectionString: string;
    applicationName: string;
    databasePoolMax: number;
    queuePoolMax: number;
    handlers: readonly JobHandler[];
    logger: Logger;
    pollingIntervalSeconds?: number;
    shutdownTimeoutMs?: number;
};

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 30_000;

export class PermanentJobError extends Error {
    override readonly name = "PermanentJobError";
}

function markSpanFailed(reason: string) {
    trace.getActiveSpan()?.setStatus({ code: SpanStatusCode.ERROR, message: reason });
}

export async function startWorker(options: WorkerOptions) {
    const { logger } = options;

    const database = createDatabase({
        connectionString: options.connectionString,
        maxConnections: options.databasePoolMax,
        applicationName: options.applicationName,
        onPoolError: (error) => logger.error({ err: error }, "database pool error"),
    });

    const boss = createQueueClient({
        connectionString: options.connectionString,
        applicationName: `${options.applicationName}:queue`,
        maxConnections: options.queuePoolMax,
        role: "worker",
    });
    boss.on("error", (error) => logger.error({ err: error }, "queue error"));

    async function runJob(handler: JobHandler, job: Job<unknown>): Promise<JobResult> {
        const jobLogger = logger.child({
            queue: job.name,
            jobId: job.id,
            retryCount: job.retryCount,
        });
        const data = readJobData(handler.queue, job.data);

        if (!data.ok) {
            const rejection = data.error;
            jobLogger.error({ rejection }, "job rejected permanently");
            markSpanFailed(rejection.reason);
            return { id: job.id, status: "deadletter", output: rejection };
        }

        try {
            const output = await handler.handle(data.value, {
                db: database.db,
                queue: boss,
                logger: jobLogger,
                job: { id: job.id, name: job.name, retryCount: job.retryCount },
            });
            jobLogger.info("job completed");
            return { id: job.id, status: "completed", output };
        } catch (error) {
            const failure =
                error instanceof Error
                    ? { name: error.name, message: error.message, stack: error.stack }
                    : { name: "NonError", message: String(error) };

            if (error instanceof PermanentJobError) {
                jobLogger.error({ err: error }, "job failed permanently");
                markSpanFailed("permanent_failure");
                return {
                    id: job.id,
                    status: "deadletter",
                    output: { reason: "permanent_failure", error: failure },
                };
            }

            jobLogger.warn({ err: error }, "job failed, will retry if attempts remain");
            markSpanFailed("retryable_failure");
            return {
                id: job.id,
                status: "failed",
                output: { reason: "retryable_failure", error: failure },
            };
        }
    }

    try {
        await boss.start();

        const provisioned = await Promise.all(
            options.handlers.map(
                async (handler) => (await boss.getQueue(handler.queue.name)) !== null,
            ),
        );
        const missing = options.handlers
            .filter((_, index) => !provisioned[index])
            .map((handler) => handler.queue.name);
        if (missing.length > 0) {
            throw new Error(
                `Queues are not provisioned: ${missing.join(", ")}. Run the migration first.`,
            );
        }

        const workOptions = {
            batchSize: 1,
            perJobResults: true,
            ...(options.pollingIntervalSeconds === undefined
                ? {}
                : { pollingIntervalSeconds: options.pollingIntervalSeconds }),
        } as const;

        const register = (handler: JobHandler) =>
            boss.work(handler.queue.name, workOptions, (jobs) =>
                Promise.all(jobs.map((job) => runJob(handler, job))),
            );

        await Promise.all(options.handlers.map(register));
    } catch (error) {
        await boss.stop({ graceful: false }).catch(() => {});
        await database.close().catch(() => {});
        throw error;
    }

    logger.info(
        {
            queues: options.handlers.map((handler) => handler.queue.name),
            databasePoolMax: options.databasePoolMax,
            queuePoolMax: options.queuePoolMax,
        },
        "worker started",
    );

    let stopping: Promise<void> | undefined;

    return {
        boss,
        database,
        stop() {
            stopping ??= (async () => {
                logger.info("worker stopping");
                await boss.stop({
                    graceful: true,
                    timeout: options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS,
                });
                await database.close();
                logger.info("worker stopped");
            })();
            return stopping;
        },
    };
}

export type Worker = Awaited<ReturnType<typeof startWorker>>;
