import { type } from "arktype";
import type { QueueOptions } from "pg-boss";

export type QueueDefinition<Payload extends object = object> = {
    name: string;
    version: number;
    payload: type<Payload>;
    options: QueueOptions;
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

const WEEK_SECONDS = 7 * 24 * 60 * 60;

export const orderExpirationQueue = defineQueue({
    name: "order.expire",
    version: 1,
    payload: type({ orderId: "string.uuid" }),
    options: { retryLimit: 5, retryBackoff: true, retryDelay: 5, deleteAfterSeconds: WEEK_SECONDS },
});

export const overdueOrdersSweepQueue = defineQueue({
    name: "order.expire-overdue",
    version: 1,
    payload: type({}),
    options: { retryLimit: 0, deleteAfterSeconds: 24 * 60 * 60 },
    schedule: "* * * * *",
});

export const applicationQueues: readonly QueueDefinition[] = [
    diagnosticPingQueue,
    orderExpirationQueue,
    overdueOrdersSweepQueue,
];
