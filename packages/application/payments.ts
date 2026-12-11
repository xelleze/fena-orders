import type { Currency } from "@orders/domain/reference";

/** How the simulated provider should answer; a real provider would decide this itself. */
export type SimulatedPaymentOutcome = "success" | "decline";

export type PaymentRequest = {
    orderId: string;
    amountMinor: bigint;
    currency: Currency;
    simulate: SimulatedPaymentOutcome;
};

export type PaymentResult =
    | { status: "succeeded"; reference: string }
    | { status: "failed"; reference: string | null; failureCode: string };

/**
 * A real provider cannot take part in a database transaction: it needs intermediate payment
 * states, provider idempotency keys and reconciliation. The simulated provider answers at once.
 */
export type PaymentProvider = {
    id: string;
    charge(request: PaymentRequest): PaymentResult;
};
