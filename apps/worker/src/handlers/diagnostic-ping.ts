import { diagnosticPingQueue } from "@orders/queue";
import type { JobHandler } from "../worker";

export const diagnosticPingHandler: JobHandler<typeof diagnosticPingQueue> = {
    queue: diagnosticPingQueue,
    handle(payload) {
        return Promise.resolve({ echo: payload, processedAt: new Date().toISOString() });
    },
};
