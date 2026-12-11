import { type } from "arktype";
import type { Queue } from "pg-boss";

export type QueueDefinition<Payload extends object = object> = {
    name: string;
    version: number;
    payload: type<Payload>;
    options: Omit<Queue, "name">;
    /** A cron expression; provisioning registers it so the worker sends one job per occurrence. */
    schedule?: string;
};

export function defineQueue<Payload extends object>(definition: QueueDefinition<Payload>) {
    return definition;
}

export type PayloadOf<Q> = Q extends QueueDefinition<infer Payload> ? Payload : never;

export const diagnosticPingQueue = defineQueue({
    name: "diagnostic.ping",
    version: 1,
    payload: type({ message: "string", sentAt: "string" }),
    options: { retryLimit: 3, retryBackoff: true, retryDelay: 1, deleteAfterSeconds: 3_600 },
});

/** pg-boss has one retention setting for completed and failed jobs, so both are kept for 30 days. */
const BUSINESS_JOB_RETENTION_SECONDS = 30 * 24 * 60 * 60;

export const orderExpirationQueue = defineQueue({
    name: "order.expire",
    version: 1,
    payload: type({ orderId: "string.uuid" }),
    options: {
        retryLimit: 5,
        retryBackoff: true,
        retryDelay: 5,
        deleteAfterSeconds: BUSINESS_JOB_RETENTION_SECONDS,
    },
});

export const overdueOrdersSweepQueue = defineQueue({
    name: "order.expire-overdue",
    version: 1,
    payload: type({}),
    options: { retryLimit: 0, deleteAfterSeconds: 24 * 60 * 60 },
    schedule: "* * * * *",
});

/**
 * Exponential backoff from 30 s with jitter. The notification or refund row caps its own attempts at
 * five; the extra pg-boss retries only absorb runs that failed before claiming an attempt, such as
 * a database outage. A run that dies holding a lease is retried after `expireInSeconds`, once the
 * lease has lapsed. `exclusive` allows one queued, retrying or active job per singleton key (row
 * and generation), so the recovery sweeps can resend without duplicating a live job.
 */
const PROVIDER_JOB_OPTIONS = {
    policy: "exclusive",
    retryLimit: 9,
    retryDelay: 30,
    retryBackoff: true,
    retryDelayMax: 900,
    expireInSeconds: 120,
    deleteAfterSeconds: BUSINESS_JOB_RETENTION_SECONDS,
};

export const notificationDeliveryQueue = defineQueue({
    name: "notification.deliver",
    version: 1,
    payload: type({ notificationId: "string.uuid", generation: "number.integer >= 1" }),
    options: PROVIDER_JOB_OPTIONS,
});

export const refundProcessingQueue = defineQueue({
    name: "refund.process",
    version: 1,
    payload: type({ refundRequestId: "string.uuid", generation: "number.integer >= 1" }),
    options: PROVIDER_JOB_OPTIONS,
});

const RECOVERY_SWEEP_OPTIONS = { retryLimit: 0, deleteAfterSeconds: 24 * 60 * 60 };

export const notificationRecoveryQueue = defineQueue({
    name: "notification.recover",
    version: 1,
    payload: type({}),
    options: RECOVERY_SWEEP_OPTIONS,
    schedule: "* * * * *",
});

export const refundRecoveryQueue = defineQueue({
    name: "refund.recover",
    version: 1,
    payload: type({}),
    options: RECOVERY_SWEEP_OPTIONS,
    schedule: "* * * * *",
});

export const applicationQueues: readonly QueueDefinition[] = [
    diagnosticPingQueue,
    orderExpirationQueue,
    overdueOrdersSweepQueue,
    notificationDeliveryQueue,
    refundProcessingQueue,
    notificationRecoveryQueue,
    refundRecoveryQueue,
];
