import { DatabaseUnavailableError } from "@orders/db/errors";
import { Result } from "@orders/errors";
import { createQueueClient, type QueueClient } from "@orders/queue";
import { env } from "./env";
import { logger } from "./logger";

const queue = createQueueClient({
    connectionString: env.DATABASE_URL,
    applicationName: "orders-api:queue",
    maxConnections: 2,
    role: "producer",
});
queue.on("error", (error) => logger.error({ err: error }, "queue error"));

let starting: Promise<QueueClient> | undefined;

function start() {
    starting ??= queue
        .start()
        .then(() => queue)
        .catch((error: unknown) => {
            starting = undefined;
            throw error;
        });
    return starting;
}

/** Not awaited at startup, so the API can serve (and report 503s) while PostgreSQL is down. */
export function startQueueInBackground() {
    start().catch((error: unknown) => logger.warn({ err: error }, "queue client not started yet"));
}

/** The producer client, started on first use if the startup attempt failed. */
export async function startedQueue() {
    try {
        return Result.ok(await start());
    } catch (error) {
        logger.warn({ err: error }, "queue client unavailable");
        return Result.err(new DatabaseUnavailableError("queue client unavailable", null));
    }
}

export async function stopQueue() {
    if (starting === undefined) return;
    await starting.then(
        (client) => client.stop({ graceful: false }),
        () => {},
    );
}
