import { AppError, ErrorCode } from "@orders/errors";

export class CheckoutChangedError extends AppError<typeof ErrorCode.CHECKOUT_CHANGED> {
    override readonly name = "CheckoutChangedError";

    constructor() {
        super(
            ErrorCode.CHECKOUT_CHANGED,
            "Prices, coupons or availability changed since the preview. Review the checkout and confirm again.",
        );
    }
}

export class OrderNotPayableError extends AppError<typeof ErrorCode.ORDER_NOT_PAYABLE> {
    override readonly name = "OrderNotPayableError";

    constructor() {
        super(ErrorCode.ORDER_NOT_PAYABLE, "This order has already been paid.");
    }
}

export class OrderExpiredError extends AppError<typeof ErrorCode.ORDER_EXPIRED> {
    override readonly name = "OrderExpiredError";

    constructor() {
        super(
            ErrorCode.ORDER_EXPIRED,
            "The payment window for this order has closed. Place a new order.",
        );
    }
}

export class CouponAlreadyRedeemedError extends AppError<typeof ErrorCode.COUPON_ALREADY_REDEEMED> {
    override readonly name = "CouponAlreadyRedeemedError";

    constructor() {
        super(
            ErrorCode.COUPON_ALREADY_REDEEMED,
            "A coupon on this order has already been used. Place a new order without it.",
        );
    }
}

export class OrderNotRefundableError extends AppError<typeof ErrorCode.ORDER_NOT_REFUNDABLE> {
    override readonly name = "OrderNotRefundableError";

    constructor() {
        super(
            ErrorCode.ORDER_NOT_REFUNDABLE,
            "Only a paid order that is not refunded can be refunded.",
        );
    }
}

export class RefundWindowClosedError extends AppError<typeof ErrorCode.REFUND_WINDOW_CLOSED> {
    override readonly name = "RefundWindowClosedError";

    constructor() {
        super(
            ErrorCode.REFUND_WINDOW_CLOSED,
            "Refunds are accepted for 30 days after payment, and that period has ended.",
        );
    }
}

export class RefundInProgressError extends AppError<typeof ErrorCode.REFUND_IN_PROGRESS> {
    override readonly name = "RefundInProgressError";

    constructor() {
        super(ErrorCode.REFUND_IN_PROGRESS, "A refund for this order is already in progress.");
    }
}

export class NotificationNotRetryableError extends AppError<
    typeof ErrorCode.NOTIFICATION_NOT_RETRYABLE
> {
    override readonly name = "NotificationNotRetryableError";

    constructor() {
        super(
            ErrorCode.NOTIFICATION_NOT_RETRYABLE,
            "Only a notification whose delivery failed can be retried.",
        );
    }
}

export class RefundRecoveryRequiredError extends AppError<
    typeof ErrorCode.REFUND_RECOVERY_REQUIRED
> {
    override readonly name = "RefundRecoveryRequiredError";

    constructor() {
        super(
            ErrorCode.REFUND_RECOVERY_REQUIRED,
            "The refund for this order failed. Retry that refund instead of requesting a new one.",
        );
    }
}

export class RefundNotRetryableError extends AppError<typeof ErrorCode.REFUND_NOT_RETRYABLE> {
    override readonly name = "RefundNotRetryableError";

    constructor() {
        super(ErrorCode.REFUND_NOT_RETRYABLE, "Only a refund that failed can be retried.");
    }
}
