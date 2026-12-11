import type { TX } from "@orders/db";
import { sql } from "drizzle-orm";
import { fromDrizzle, type PgBoss, type SendOptions } from "pg-boss";
import { toJobData } from "./job-data";
import type { PayloadOf, QueueDefinition } from "./queues";

/** Inserts the job through `tx`, so it commits or rolls back with the rest of the transaction. */
export async function enqueue<Q extends QueueDefinition>(
    boss: PgBoss,
    tx: TX,
    queue: Q,
    payload: PayloadOf<Q>,
    options?: Omit<SendOptions, "db">,
): Promise<string> {
    const id = await boss.send(queue.name, toJobData(queue, payload), {
        ...options,
        db: fromDrizzle(tx, sql),
    });
    if (id === null) throw new Error(`Job for queue "${queue.name}" was not created`);
    return id;
}
