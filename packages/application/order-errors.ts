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
