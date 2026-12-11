import type { BadgeTone } from "@/components/badge";
import type {
    IgnoredCouponReason,
    Notification,
    OrderStatus,
    PaymentStatus,
    RefundStatus,
} from "@/api/types";

type StatusPresentation = { label: string; tone: BadgeTone };

export const ORDER_STATUS: Record<OrderStatus, StatusPresentation> = {
    pending_payment: { label: "Awaiting payment", tone: "warning" },
    confirmed: { label: "Confirmed", tone: "success" },
    expired: { label: "Expired", tone: "neutral" },
    refunded: { label: "Refunded", tone: "info" },
};

export const ORDER_STATUS_FILTERS = Object.keys(ORDER_STATUS) as OrderStatus[];

export const PAYMENT_STATUS: Record<PaymentStatus, StatusPresentation> = {
    pending: { label: "Unpaid", tone: "warning" },
    paid: { label: "Paid", tone: "success" },
    expired: { label: "Not paid", tone: "neutral" },
    refunded: { label: "Refunded", tone: "info" },
};

export const REFUND_STATUS: Record<RefundStatus, StatusPresentation> = {
    pending: { label: "Refund queued", tone: "progress" },
    processing: { label: "Refund processing", tone: "progress" },
    succeeded: { label: "Refund completed", tone: "info" },
    failed: { label: "Refund failed", tone: "danger" },
};

export const NOTIFICATION_STATUS: Record<Notification["status"], StatusPresentation> = {
    pending: { label: "Queued", tone: "progress" },
    processing: { label: "Sending", tone: "progress" },
    sent: { label: "Sent", tone: "success" },
    failed: { label: "Failed", tone: "danger" },
};

export const NOTIFICATION_TYPE: Record<Notification["type"], string> = {
    order_confirmation: "Order confirmation",
    refund_confirmation: "Refund confirmation",
};

export const IGNORED_COUPON_REASON: Record<IgnoredCouponReason, string> = {
    unknown: "Code not recognised",
    expired: "This coupon has expired",
    invalid_rate: "This coupon isn't valid",
    already_redeemed: "You've already used this coupon",
    no_matching_products: "No items in your cart qualify",
    no_monetary_benefit: "Wouldn't reduce your total",
};
