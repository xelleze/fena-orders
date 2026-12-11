import type { DB } from "@orders/db";
import { expireDueOrders } from "@orders/db/queries/orders";
import { orderExpirationQueue, overdueOrdersSweepQueue } from "@orders/queue";
import type { JobHandler } from "../worker";

export const DEFAULT_SWEEP_BATCH_SIZE = 100;

async function expireInBatches(db: DB, batchSize: number, expiredSoFar = 0): Promise<number> {
    const expired = await expireDueOrders(db, { limit: batchSize });
    if (!expired.ok) throw expired.error;
    const total = expiredSoFar + expired.value.length;
    return expired.value.length < batchSize ? total : expireInBatches(db, batchSize, total);
}

/** Expires one order once its deadline has passed. Paid, already expired or early orders are left alone. */
export const orderExpirationHandler: JobHandler<typeof orderExpirationQueue> = {
    queue: orderExpirationQueue,
    async handle(payload, { db, logger }) {
        const expired = await expireDueOrders(db, { orderId: payload.orderId, limit: 1 });
        if (!expired.ok) throw expired.error;
        if (expired.value.length > 0) logger.info({ orderId: payload.orderId }, "order expired");
        return { expired: expired.value.length };
    },
};

/** Recovers expirations whose job was lost or delayed, in batches, once a minute. */
export function overdueOrdersSweepHandler(
    batchSize: number,
): JobHandler<typeof overdueOrdersSweepQueue> {
    return {
        queue: overdueOrdersSweepQueue,
        async handle(_payload, { db, logger }) {
            const total = await expireInBatches(db, batchSize);
            if (total > 0) logger.info({ expired: total }, "overdue orders expired");
            return { expired: total };
        },
    };
}
