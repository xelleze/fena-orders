import { processRefund, recoverRefundJobs, type RefundProvider } from "@orders/application/refunds";
import { refundProcessingQueue, refundRecoveryQueue } from "@orders/queue";
import type { JobHandler } from "../worker";
import { settleJob } from "./notifications";

export function refundProcessingHandler(
    refunds: RefundProvider,
    timeoutMs: number,
): JobHandler<typeof refundProcessingQueue> {
    return {
        queue: refundProcessingQueue,
        async handle(payload, { db, queue, logger }) {
            const outcome = await processRefund({ db, queue, refunds, timeoutMs, logger }, payload);
            if (!outcome.ok) throw outcome.error;
            return settleJob(outcome.value);
        },
    };
}

export function refundRecoveryHandler(batchSize: number): JobHandler<typeof refundRecoveryQueue> {
    return {
        queue: refundRecoveryQueue,
        async handle(_payload, { db, queue, logger }) {
            const resent = await recoverRefundJobs({ db, queue }, batchSize);
            if (!resent.ok) throw resent.error;
            if (resent.value > 0) logger.info({ resent: resent.value }, "refund jobs recovered");
            return { resent: resent.value };
        },
    };
}
