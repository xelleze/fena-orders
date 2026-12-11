export const ErrorCode = {
    UNIQUE_CONSTRAINT: "UNIQUE_CONSTRAINT",
    FOREIGN_KEY: "FOREIGN_KEY",
    NOT_NULL: "NOT_NULL",
    CHECK_CONSTRAINT: "CHECK_CONSTRAINT",
    UNAUTHORIZED: "UNAUTHORIZED",
    FORBIDDEN: "FORBIDDEN",
    VALIDATION: "VALIDATION",
    DB_ERROR: "DB_ERROR",
    NOT_FOUND: "NOT_FOUND",
    UNKNOWN: "UNKNOWN",
    INTERNAL: "INTERNAL",
    SERVICE_UNAVAILABLE: "SERVICE_UNAVAILABLE",
    PRODUCT_NOT_FOUND: "PRODUCT_NOT_FOUND",
    INSUFFICIENT_STOCK: "INSUFFICIENT_STOCK",
    PRICE_UNAVAILABLE: "PRICE_UNAVAILABLE",
    COUPON_COMBINATION_REJECTED: "COUPON_COMBINATION_REJECTED",
    ORDER_LIMIT_EXCEEDED: "ORDER_LIMIT_EXCEEDED",
    FX_UNAVAILABLE: "FX_UNAVAILABLE",
    CHECKOUT_CHANGED: "CHECKOUT_CHANGED",
    ORDER_NOT_PAYABLE: "ORDER_NOT_PAYABLE",
    ORDER_EXPIRED: "ORDER_EXPIRED",
    COUPON_ALREADY_REDEEMED: "COUPON_ALREADY_REDEEMED",
    IDEMPOTENCY_KEY_REUSED: "IDEMPOTENCY_KEY_REUSED",
    ORDER_NOT_REFUNDABLE: "ORDER_NOT_REFUNDABLE",
    REFUND_WINDOW_CLOSED: "REFUND_WINDOW_CLOSED",
    REFUND_IN_PROGRESS: "REFUND_IN_PROGRESS",
    REFUND_RECOVERY_REQUIRED: "REFUND_RECOVERY_REQUIRED",
    REFUND_NOT_RETRYABLE: "REFUND_NOT_RETRYABLE",
    NOTIFICATION_NOT_RETRYABLE: "NOTIFICATION_NOT_RETRYABLE",
} as const;

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];

/** The only error shape sent to clients: never database messages, constraint names or values. */
export type ApiError<C extends ErrorCodeValue = ErrorCodeValue> = {
    code: C;
    message: string;
};

type Ok<T> = { ok: true; value: T };
type Err<E> = { ok: false; error: E };
export type ResultValue<T, E = AppError> = Ok<T> | Err<E>;

function ok(): Ok<void>;
function ok<T>(value: T): Ok<T>;
function ok<T>(value?: T): Ok<T | undefined> {
    return { ok: true, value };
}
const err = <E>(error: E): Err<E> => ({ ok: false, error });

export const Result = {
    ok,
    err,
};

export class AppError<C extends ErrorCodeValue = ErrorCodeValue> extends Error {
    public override readonly name: string = "AppError";

    constructor(
        public readonly code: C,
        message: string,
    ) {
        super(message);
    }

    toApiError(): ApiError<C> {
        return {
            code: this.code,
            message: this.message,
        };
    }
}

export function trySync<T, E>(op: () => T, onError: (error: unknown) => E): ResultValue<T, E> {
    try {
        return Result.ok(op());
    } catch (error) {
        return Result.err(onError(error));
    }
}

export function createTry<E>(onError: (error: unknown) => E) {
    return <T>(op: () => T): ResultValue<T, E> => {
        try {
            return Result.ok(op());
        } catch (error) {
            return Result.err(onError(error));
        }
    };
}

export class NotFoundError extends AppError<typeof ErrorCode.NOT_FOUND> {
    override readonly name = "NotFoundError";

    constructor() {
        super(ErrorCode.NOT_FOUND, "Record not found");
    }
}

/** The message is shown to clients, so it must describe the rule, never echo the rejected value. */
export class InvalidInputError extends AppError<typeof ErrorCode.VALIDATION> {
    override readonly name = "InvalidInputError";

    constructor(message: string) {
        super(ErrorCode.VALIDATION, message);
    }
}

/** The actor can see the target, but isn't allowed to perform the action. */
export class ForbiddenError extends AppError<typeof ErrorCode.FORBIDDEN> {
    override readonly name = "ForbiddenError";

    constructor() {
        super(ErrorCode.FORBIDDEN, "You don't have permission to do this.");
    }
}
