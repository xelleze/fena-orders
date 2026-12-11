import type { JobHandler } from "../worker";
import { diagnosticPingHandler } from "./diagnostic-ping";
import {
    DEFAULT_SWEEP_BATCH_SIZE,
    orderExpirationHandler,
    overdueOrdersSweepHandler,
} from "./order-expiration";

export type HandlerOptions = { sweepBatchSize?: number | undefined };

export function createHandlers(options: HandlerOptions = {}): readonly JobHandler[] {
    return [
        diagnosticPingHandler as JobHandler,
        orderExpirationHandler as JobHandler,
        overdueOrdersSweepHandler(options.sweepBatchSize ?? DEFAULT_SWEEP_BATCH_SIZE) as JobHandler,
    ];
}
