import { randomUUID } from "node:crypto";
import { defineQueue, type QueueClient, type QueueDefinition } from "@orders/queue";
import { type } from "arktype";

export const TestPayload = type({
    reference: "string",
    amountMinor: "number.integer",
    lines: type({ sku: "string", quantity: "number.integer" }).array(),
    metadata: { note: "string | null", flagged: "boolean" },
});

export async function createIsolatedQueue(
    boss: QueueClient,
    options: QueueDefinition["options"] = {},
) {
    const queue = defineQueue({
        name: `test.${randomUUID()}`,
        version: 1,
        payload: TestPayload,
        options: { retryLimit: 0, ...options },
    });
    await boss.createQueue(queue.name, queue.options);
    return queue;
}

export async function deleteQueues(boss: QueueClient, queues: QueueDefinition[]) {
    await Promise.all(queues.splice(0).map((queue) => boss.deleteQueue(queue.name)));
}

export function samplePayload(reference = `ord_${randomUUID()}`) {
    return {
        reference,
        amountMinor: 12_345,
        lines: [
            { sku: "chair-oak", quantity: 2 },
            { sku: "lamp-ü", quantity: 1 },
        ],
        metadata: { note: null, flagged: false },
    };
}
