import type { RefundProvider } from "@orders/application/refunds";

/** Always succeeds. The reference derives from the idempotency key, so a repeated call is the same refund. */
export const simulatedRefundProvider: RefundProvider = {
    id: "simulated",
    refund(request) {
        return Promise.resolve({
            status: "succeeded",
            reference: `sim_refund_${request.refundRequestId}`,
        });
    },
};
