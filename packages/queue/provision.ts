import { createQueueClient } from "./client";
import { toJobData } from "./job-data";
import type { QueueDefinition } from "./queues";

/**
 * Installs or upgrades the pg-boss schema and creates the application's queues. Runs as a
 * deployment step, like the application migrations; API and worker processes never migrate.
 */
export async function provisionQueues(options: {
    connectionString: string;
    queues: readonly QueueDefinition[];
}) {
    const boss = createQueueClient({
        connectionString: options.connectionString,
        applicationName: "orders-queue-migrator",
        maxConnections: 1,
        role: "migrator",
    });

    await boss.start();
    try {
        await Promise.all(
            options.queues.map(async (queue) => {
                const existing = await boss.getQueue(queue.name);
                const { policy = "standard", ...updatable } = queue.options;
                if (existing && existing.policy !== policy) {
                    throw new Error(
                        `Queue "${queue.name}" has policy "${existing.policy}" but needs "${policy}"; pg-boss cannot change it in place.`,
                    );
                }
                if (existing) await boss.updateQueue(queue.name, updatable);
                else await boss.createQueue(queue.name, queue.options);
                if (queue.schedule !== undefined) {
                    await boss.schedule(queue.name, queue.schedule, toJobData(queue, {}));
                }
            }),
        );
    } finally {
        await boss.stop({ graceful: false });
    }
}
