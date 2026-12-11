import { type } from "arktype";
import type { QueueOptions } from "pg-boss";

export type QueueDefinition<Payload extends object = object> = {
    name: string;
    version: number;
    payload: type<Payload>;
    options: QueueOptions;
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

export const applicationQueues: readonly QueueDefinition[] = [diagnosticPingQueue];
