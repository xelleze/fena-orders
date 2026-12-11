import { AppError, ErrorCode } from "@orders/errors";

export class ProductNotFoundError extends AppError<typeof ErrorCode.PRODUCT_NOT_FOUND> {
    override readonly name = "ProductNotFoundError";

    constructor() {
        super(ErrorCode.PRODUCT_NOT_FOUND, "One or more products in the order do not exist.");
    }
}

export class InsufficientStockError extends AppError<typeof ErrorCode.INSUFFICIENT_STOCK> {
    override readonly name = "InsufficientStockError";

    constructor() {
        super(
            ErrorCode.INSUFFICIENT_STOCK,
            "One or more products do not have enough stock for the requested quantity.",
        );
    }
}

export class PriceUnavailableError extends AppError<typeof ErrorCode.PRICE_UNAVAILABLE> {
    override readonly name = "PriceUnavailableError";

    constructor() {
        super(ErrorCode.PRICE_UNAVAILABLE, "One or more products cannot currently be sold.");
    }
}

export class CouponCombinationRejectedError extends AppError<
    typeof ErrorCode.COUPON_COMBINATION_REJECTED
> {
    override readonly name = "CouponCombinationRejectedError";

    constructor() {
        super(
            ErrorCode.COUPON_COMBINATION_REJECTED,
            "This coupon combination would make a paid product free. Remove a coupon and try again.",
        );
    }
}

export class OrderLimitExceededError extends AppError<typeof ErrorCode.ORDER_LIMIT_EXCEEDED> {
    override readonly name = "OrderLimitExceededError";

    constructor() {
        super(
            ErrorCode.ORDER_LIMIT_EXCEEDED,
            "The order total exceeds the maximum allowed amount.",
        );
    }
}
