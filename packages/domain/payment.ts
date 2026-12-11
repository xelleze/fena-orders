export const PAYMENT_ATTEMPT_STATUSES = ["succeeded", "failed"] as const;
export type PaymentAttemptStatus = (typeof PAYMENT_ATTEMPT_STATUSES)[number];

export const REFUND_REQUEST_STATUSES = ["pending", "processing", "succeeded", "failed"] as const;
export type RefundRequestStatus = (typeof REFUND_REQUEST_STATUSES)[number];
