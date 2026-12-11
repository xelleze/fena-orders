import type { RefundProvider } from "@orders/application/refunds";
import { simulatedRefundProvider } from "@orders/providers/simulated-refunds";
import type { JobHandler } from "../worker";
import { diagnosticPingHandler } from "./diagnostic-ping";
import { notificationDeliveryHandler, notificationRecoveryHandler } from "./notifications";
import {
    DEFAULT_SWEEP_BATCH_SIZE,
    orderExpirationHandler,
    overdueOrdersSweepHandler,
} from "./order-expiration";
import { refundProcessingHandler, refundRecoveryHandler } from "./refunds";

const DEFAULT_PROVIDER_TIMEOUT_MS = 10_000;
const RECOVERY_BATCH_SIZE = 100;

export type HandlerOptions = {
    sweepBatchSize?: number | undefined;
    providerTimeoutMs?: number | undefined;
    refunds?: RefundProvider | undefined;
};

export function createHandlers(options: HandlerOptions = {}): readonly JobHandler[] {
    const timeoutMs = options.providerTimeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
    return [
        diagnosticPingHandler as JobHandler,
        orderExpirationHandler as JobHandler,
        overdueOrdersSweepHandler(options.sweepBatchSize ?? DEFAULT_SWEEP_BATCH_SIZE) as JobHandler,
        notificationDeliveryHandler(timeoutMs) as JobHandler,
        refundProcessingHandler(
            options.refunds ?? simulatedRefundProvider,
            timeoutMs,
        ) as JobHandler,
        notificationRecoveryHandler(RECOVERY_BATCH_SIZE) as JobHandler,
        refundRecoveryHandler(RECOVERY_BATCH_SIZE) as JobHandler,
    ];
}
