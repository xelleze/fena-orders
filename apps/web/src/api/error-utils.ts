type ApiErrorPayload = {
    code: string;
    message: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function getApiErrorPayload(error: unknown): ApiErrorPayload | null {
    if (!isRecord(error) || !("value" in error) || !isRecord(error.value)) {
        return null;
    }

    const code = error.value.code;
    const message = error.value.message;

    if (typeof code !== "string" || typeof message !== "string") {
        return null;
    }

    return {
        code,
        message,
    };
}

export function getApiErrorStatus(error: unknown): number | null {
    if (!isRecord(error) || typeof error.status !== "number") return null;
    return error.status;
}

export function getApiErrorCode(error: unknown): string | null {
    return getApiErrorPayload(error)?.code ?? null;
}

/** No response, or a 5xx: the server stored nothing, so the same request may be sent again. */
export function isTransportError(error: unknown) {
    const status = getApiErrorStatus(error);
    return status === null || status >= 500;
}

const MAX_TRANSPORT_RETRIES = 2;

export function retryTransportErrors(failureCount: number, error: unknown) {
    return failureCount < MAX_TRANSPORT_RETRIES && isTransportError(error);
}

export function transportRetryDelay(attempt: number) {
    return Math.min(500 * 2 ** attempt, 4000);
}

const FRIENDLY_MESSAGES: Record<string, string> = {
    NOT_FOUND: "We couldn't find what you were looking for.",
    VALIDATION: "Some of the details aren't valid. Check them and try again.",
    PRODUCT_NOT_FOUND: "An item in your cart is no longer sold. Remove it to continue.",
    INSUFFICIENT_STOCK: "There isn't enough stock for an item in your cart.",
    PRICE_UNAVAILABLE: "An item in your cart has no price at the moment. Remove it to continue.",
    COUPON_COMBINATION_REJECTED:
        "These coupons together would make an item free, which isn't allowed. Remove one of them.",
    ORDER_LIMIT_EXCEEDED: "This order is larger than we can accept in one checkout.",
    FX_UNAVAILABLE:
        "We can't convert prices into your currency right now. Try again in a few minutes.",
    CHECKOUT_CHANGED: "The price of your order changed. Review the updated total.",
    ORDER_NOT_PAYABLE: "This order can no longer be paid.",
    ORDER_EXPIRED: "The payment deadline for this order has passed.",
    COUPON_ALREADY_REDEEMED:
        "A coupon on this order has already been used, so it can't be paid. Start a new order.",
    IDEMPOTENCY_KEY_REUSED: "This request conflicts with an earlier one. Refresh and try again.",
    ORDER_NOT_REFUNDABLE: "This order can't be refunded.",
    REFUND_WINDOW_CLOSED: "The 30-day refund window for this order has closed.",
    REFUND_IN_PROGRESS: "A refund for this order is already in progress.",
    REFUND_RECOVERY_REQUIRED: "A previous refund failed. Retry that refund instead.",
    REFUND_NOT_RETRYABLE: "This refund can't be retried in its current state.",
    NOTIFICATION_NOT_RETRYABLE: "This email can't be resent in its current state.",
    SERVICE_UNAVAILABLE: "The service is temporarily unavailable. Try again shortly.",
};

export function describeApiError(error: unknown) {
    const payload = getApiErrorPayload(error);
    if (payload === null) {
        return getApiErrorStatus(error) === null
            ? "We couldn't reach the server. Check your connection and try again."
            : "Something went wrong. Try again.";
    }
    return FRIENDLY_MESSAGES[payload.code] ?? payload.message;
}
