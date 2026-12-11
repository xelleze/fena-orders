import { createLogger, createSpanProcessors, registerTracing } from "@orders/telemetry";
import { parseWorkerEnv } from "./env";
import { createHandlers } from "./handlers";
import { startWorker } from "./worker";

const SERVICE_NAME = "orders-worker";
const DEFAULT_DATABASE_POOL_MAX = 5;
const DEFAULT_QUEUE_POOL_MAX = 4;
const SHUTDOWN_TIMEOUT_MS = 30_000;
const SHUTDOWN_DEADLINE_MS = SHUTDOWN_TIMEOUT_MS + 5_000;

const parsed = parseWorkerEnv(process.env);
if (!parsed.ok) {
    console.error(`Invalid environment variables:\n\n${parsed.summary}`);
    process.exit(1);
}
const { env } = parsed;

const tracing = registerTracing({
    serviceName: SERVICE_NAME,
    spanProcessors: createSpanProcessors({
        exporter: env.TRACE_EXPORTER,
        axiomToken: env.AXIOM_TOKEN,
        axiomDataset: SERVICE_NAME,
        axiomTracesUrl: env.AXIOM_TRACES_URL,
    }),
});

const logger = createLogger({ service: SERVICE_NAME, level: env.LOG_LEVEL ?? "info" });
logger.info({ traceExporter: env.TRACE_EXPORTER ?? "none" }, "trace export configured");

process.on("unhandledRejection", (reason) => {
    logger.fatal({ err: reason }, "unhandled rejection");
    process.exit(1);
});
process.on("uncaughtException", (error) => {
    logger.fatal({ err: error }, "uncaught exception");
    process.exit(1);
});

let worker: Awaited<ReturnType<typeof startWorker>>;
try {
    worker = await startWorker({
        connectionString: env.DATABASE_URL,
        applicationName: SERVICE_NAME,
        databasePoolMax: env.DATABASE_POOL_MAX ?? DEFAULT_DATABASE_POOL_MAX,
        queuePoolMax: env.QUEUE_POOL_MAX ?? DEFAULT_QUEUE_POOL_MAX,
        handlers: createHandlers({ sweepBatchSize: env.EXPIRATION_SWEEP_BATCH_SIZE }),
        logger,
        shutdownTimeoutMs: SHUTDOWN_TIMEOUT_MS,
    });
} catch (error) {
    logger.fatal({ err: error }, "worker failed to start");
    await tracing.shutdown();
    process.exit(1);
}

async function shutdown(reason: string) {
    logger.info({ reason }, "shutdown requested");
    setTimeout(() => {
        logger.error({ timeoutMs: SHUTDOWN_DEADLINE_MS }, "worker shutdown timed out");
        process.exit(1);
    }, SHUTDOWN_DEADLINE_MS).unref();
    try {
        await worker.stop();
        await tracing.shutdown();
        process.disconnect?.();
    } catch (error) {
        logger.error({ err: error }, "shutdown failed");
        process.exitCode = 1;
    }
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

// Windows has no POSIX signals; process managers there (and the integration tests) ask over IPC.
if (process.channel) {
    process.channel.unref();
    process.on("message", (message) => {
        if (message === "shutdown") void shutdown("shutdown message");
    });
}
