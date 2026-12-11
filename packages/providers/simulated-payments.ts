import { randomUUID } from "node:crypto";
import type { PaymentProvider } from "@orders/application/payments";

export const simulatedPaymentProvider: PaymentProvider = {
    id: "simulated",
    charge(request) {
        const reference = `sim_${randomUUID()}`;
        return request.simulate === "success"
            ? { status: "succeeded", reference }
            : { status: "failed", reference, failureCode: "card_declined" };
    },
};
