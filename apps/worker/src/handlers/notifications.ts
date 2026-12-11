import { deliverNotification, recoverNotificationJobs } from "@orders/application/notifications";
import { createSimulatedEmailProvider } from "@orders/providers/simulated-email";
import { notificationDeliveryQueue, notificationRecoveryQueue } from "@orders/queue";
import { type JobHandler, PermanentJobError } from "../worker";

class RetryLaterError extends Error {
    override readonly name = "RetryLaterError";
}

/** Retries end the job as failed-for-retry; a terminal failure ends it as failed, kept for inspection. */
export function settleJob(outcome: "skipped" | "succeeded" | "sent" | "retry" | "failed") {
    if (outcome === "retry") throw new RetryLaterError("temporary failure, will retry");
    if (outcome === "failed") throw new PermanentJobError("terminal failure recorded on the row");
    return { outcome };
}

export function notificationDeliveryHandler(
    timeoutMs: number,
): JobHandler<typeof notificationDeliveryQueue> {
    return {
        queue: notificationDeliveryQueue,
        async handle(payload, { db, logger }) {
            const outcome = await deliverNotification(
                { db, email: createSimulatedEmailProvider(db), timeoutMs, logger },
                payload,
            );
            if (!outcome.ok) throw outcome.error;
            return settleJob(outcome.value);
        },
    };
}

export function notificationRecoveryHandler(
    batchSize: number,
): JobHandler<typeof notificationRecoveryQueue> {
    return {
        queue: notificationRecoveryQueue,
        async handle(_payload, { db, queue, logger }) {
            const resent = await recoverNotificationJobs({ db, queue }, batchSize);
            if (!resent.ok) throw resent.error;
            if (resent.value > 0)
                logger.info({ resent: resent.value }, "notification jobs recovered");
            return { resent: resent.value };
        },
    };
}
