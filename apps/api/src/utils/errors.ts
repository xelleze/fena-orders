import { DrizzleQueryError } from "@orders/db";
import { parseDbError } from "@orders/db/errors";
import { type ApiError, AppError, ErrorCode, type ErrorCodeValue } from "@orders/errors";
import { ElysiaStatus, HTTPError, NotFound, ParseError, status, ValidationError } from "elysia";
import { logger } from "./logger";
import { setRequestAttributes, setRequestError } from "./otel";

const INTERNAL_ERROR: ApiError = { code: ErrorCode.INTERNAL, message: "Something went wrong." };
const NOT_FOUND_ERROR: ApiError = { code: ErrorCode.NOT_FOUND, message: "Record not found" };
const UNAVAILABLE_ERROR: ApiError = {
    code: ErrorCode.SERVICE_UNAVAILABLE,
    message: "The service is temporarily unavailable. Try again shortly.",
};
const INVALID_JSON_ERROR: ApiError = {
    code: ErrorCode.VALIDATION,
    message: "The request body is not valid JSON.",
};

// A literal union, so Eden types these responses as errors rather than widening every route's data.
type ErrorHttpStatus = 401 | 403 | 404 | 409 | 422 | 500 | 503;

const DEFAULT_HTTP_STATUS: Partial<Record<ErrorCodeValue, ErrorHttpStatus>> = {
    [ErrorCode.UNAUTHORIZED]: 401,
    [ErrorCode.FORBIDDEN]: 403,
    [ErrorCode.NOT_FOUND]: 404,
    [ErrorCode.FOREIGN_KEY]: 404,
    [ErrorCode.UNIQUE_CONSTRAINT]: 409,
    [ErrorCode.VALIDATION]: 422,
    [ErrorCode.SERVICE_UNAVAILABLE]: 503,
    [ErrorCode.PRODUCT_NOT_FOUND]: 422,
    [ErrorCode.INSUFFICIENT_STOCK]: 422,
    [ErrorCode.PRICE_UNAVAILABLE]: 422,
    [ErrorCode.COUPON_COMBINATION_REJECTED]: 422,
    [ErrorCode.ORDER_LIMIT_EXCEEDED]: 422,
    [ErrorCode.FX_UNAVAILABLE]: 503,
    [ErrorCode.CHECKOUT_CHANGED]: 409,
    [ErrorCode.ORDER_NOT_PAYABLE]: 409,
    [ErrorCode.ORDER_EXPIRED]: 409,
    [ErrorCode.COUPON_ALREADY_REDEEMED]: 409,
    [ErrorCode.IDEMPOTENCY_KEY_REUSED]: 409,
    [ErrorCode.ORDER_NOT_REFUNDABLE]: 409,
    [ErrorCode.REFUND_WINDOW_CLOSED]: 409,
    [ErrorCode.REFUND_IN_PROGRESS]: 409,
    [ErrorCode.REFUND_RECOVERY_REQUIRED]: 409,
    [ErrorCode.REFUND_NOT_RETRYABLE]: 409,
    [ErrorCode.NOTIFICATION_NOT_RETRYABLE]: 409,
};

/** 503s whose own message is safe and more useful to clients than the generic one. */
const PUBLIC_UNAVAILABLE_CODES = new Set<ErrorCodeValue>([ErrorCode.FX_UNAVAILABLE]);

const OUTCOMES: Record<ErrorHttpStatus, string> = {
    401: "unauthorized",
    403: "forbidden",
    404: "not_found",
    409: "conflict",
    422: "validation_error",
    500: "internal_error",
    503: "unavailable",
};

function defaultHttpStatus(error: unknown): ErrorHttpStatus {
    if (!(error instanceof AppError)) return 500;
    const code: ErrorCodeValue = error.code;
    return DEFAULT_HTTP_STATUS[code] ?? 500;
}

/** 5xx and 404 bodies are fixed, so they never reveal internals or whether a record exists elsewhere. */
function publicBody(error: unknown, httpStatus: ErrorHttpStatus): ApiError {
    if (httpStatus === 503) {
        return error instanceof AppError && PUBLIC_UNAVAILABLE_CODES.has(error.code)
            ? error.toApiError()
            : UNAVAILABLE_ERROR;
    }
    if (httpStatus >= 500 || !(error instanceof AppError)) return INTERNAL_ERROR;
    if (httpStatus === 404) return NOT_FOUND_ERROR;
    return error.toApiError();
}

function toErrorResponse(
    error: unknown,
    httpStatus = defaultHttpStatus(error),
    attributes?: Record<string, unknown>,
) {
    setRequestError(error, {
        "app.outcome": OUTCOMES[httpStatus],
        ...attributes,
    });

    if (httpStatus === 503) logger.warn({ err: error }, "request failed: dependency unavailable");
    else if (httpStatus >= 500) logger.error({ err: error }, "request failed");

    return { httpStatus, body: publicBody(error, httpStatus) };
}

/** The status and public body for an error, for callers that store the response, e.g. idempotency. */
export function describeError(error: unknown) {
    return toErrorResponse(error);
}

/** Pass a status only where context changes it, e.g. bad request input (422) vs bad stored data (500). */
export function errorResponse(error: unknown, httpStatus?: ErrorHttpStatus) {
    const response = toErrorResponse(error, httpStatus);
    return status(response.httpStatus, response.body);
}

function normalizeThrownError(error: unknown) {
    return error instanceof DrizzleQueryError ? parseDbError(error) : error;
}

function invalidFields(error: ValidationError) {
    const fields = error.all.map((issue) => issue.path.replace(/^\//u, "").replaceAll("/", "."));
    return [...new Set(fields.filter((field) => field !== ""))];
}

/** Validation messages and details can quote the rejected input (an email, say), so only paths are kept. */
function requestValidationFailure(error: ValidationError, set: { status?: unknown }): ApiError {
    const fields = invalidFields(error);
    setRequestAttributes({
        "app.error": true,
        "error.type": "ValidationError",
        "app.error.kind": "ValidationError",
        "app.outcome": OUTCOMES[422],
        "app.validation.fields": fields,
    });
    set.status = 422;
    return {
        code: ErrorCode.VALIDATION,
        message:
            fields.length === 0
                ? "The request is invalid."
                : `Invalid value for ${fields.join(", ")}.`,
    };
}

export function handleThrownError({ error, set }: { error: unknown; set: { status?: unknown } }) {
    const kind = error instanceof Error ? error.constructor.name : typeof error;

    if (error instanceof ValidationError && error.status === 422) {
        return requestValidationFailure(error, set);
    }

    if (error instanceof ParseError) {
        setRequestAttributes({
            "app.error": true,
            "error.type": "ParseError",
            "app.error.kind": kind,
            "app.outcome": OUTCOMES[422],
        });
        set.status = 422;
        return INVALID_JSON_ERROR;
    }

    if (error instanceof NotFound) {
        setRequestError(error, { "app.error.kind": kind, "app.outcome": OUTCOMES[404] });
        set.status = 404;
        return NOT_FOUND_ERROR;
    }

    if (error instanceof HTTPError || error instanceof ElysiaStatus) {
        setRequestError(error, { "app.error.kind": kind });
        return;
    }

    const response = toErrorResponse(normalizeThrownError(error), undefined, {
        "app.error.kind": kind,
    });
    set.status = response.httpStatus;
    return response.body;
}
