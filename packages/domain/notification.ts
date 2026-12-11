export const NOTIFICATION_TYPES = ["order_confirmation", "refund_confirmation"] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const NOTIFICATION_STATUSES = ["pending", "processing", "sent", "failed"] as const;
export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];

/** The initial attempt plus four retries, per execution cycle (NOT-06). */
export const MAX_NOTIFICATION_ATTEMPTS = 5;
