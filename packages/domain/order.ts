export const ORDER_STATUSES = ["pending_payment", "confirmed", "expired", "refunded"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_REFERENCE_PATTERN = /^[\da-f]{8}$/iu;

/** The customer-facing reference, as the web app shows it. It is not unique: several orders may share one. */
export function orderReference(orderId: string) {
    return orderId.replaceAll("-", "").slice(-8).toUpperCase();
}
