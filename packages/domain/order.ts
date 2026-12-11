export const ORDER_STATUSES = ["pending_payment", "confirmed", "expired", "refunded"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_WINDOW_MINUTES = 10;
