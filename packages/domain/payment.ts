export const PAYMENT_ATTEMPT_STATUSES = ["succeeded", "failed"] as const;
export type PaymentAttemptStatus = (typeof PAYMENT_ATTEMPT_STATUSES)[number];

export const REFUND_REQUEST_STATUSES = ["pending", "processing", "succeeded", "failed"] as const;
export type RefundRequestStatus = (typeof REFUND_REQUEST_STATUSES)[number];

export const REFUND_WINDOW_DAYS = 30;

const REFUND_WINDOW_MS = REFUND_WINDOW_DAYS * 24 * 60 * 60 * 1000;

/** Inclusive: a refund requested exactly 30 elapsed days after payment is still accepted (REF-01). */
export function isWithinRefundWindow(paidAt: Date, now: Date) {
    return now.getTime() - paidAt.getTime() <= REFUND_WINDOW_MS;
}

/** Per execution cycle, mirroring notifications: the initial attempt plus four retries. */
export const MAX_REFUND_ATTEMPTS = 5;
