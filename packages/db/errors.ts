import {
    type ApiError,
    AppError,
    ErrorCode,
    type ErrorCodeValue,
    Result,
    type ResultValue,
} from "@orders/errors";
import { DrizzleError, DrizzleQueryError } from "drizzle-orm";
import { DatabaseError } from "pg";

const INTERNAL_API_ERROR: ApiError = {
    code: ErrorCode.INTERNAL,
    message: "Something went wrong.",
};

const NOT_FOUND_API_ERROR: ApiError = {
    code: ErrorCode.NOT_FOUND,
    message: "Record not found",
};

/** Maps a unique constraint name to the error clients see, e.g. a "this slug is taken" message. */
const UNIQUE_API_ERRORS: Record<string, ApiError> = {};

export class DbError extends AppError {
    override readonly name: string = "DbError";

    constructor(
        message: string,
        public readonly pgCode: string | null,
        public readonly constraint: string | null,
        code: ErrorCodeValue = ErrorCode.DB_ERROR,
    ) {
        super(code, message);
    }

    override toApiError(): ApiError {
        return INTERNAL_API_ERROR;
    }
}

export class UniqueConstraintError extends DbError {
    override readonly name = "UniqueConstraintError";

    constructor(constraint: string | null) {
        super(
            "A record with this value already exists",
            "23505",
            constraint,
            ErrorCode.UNIQUE_CONSTRAINT,
        );
    }

    override toApiError(): ApiError {
        const known = this.constraint === null ? undefined : UNIQUE_API_ERRORS[this.constraint];
        return (
            known ?? {
                code: ErrorCode.UNIQUE_CONSTRAINT,
                message: "A record with this value already exists.",
            }
        );
    }
}

/** Reported to clients exactly like a missing record, so it can't be used to probe for records. */
export class ForeignKeyError extends DbError {
    override readonly name = "ForeignKeyError";

    constructor(constraint: string | null) {
        super("Referenced record does not exist", "23503", constraint, ErrorCode.FOREIGN_KEY);
    }

    override toApiError(): ApiError {
        return NOT_FOUND_API_ERROR;
    }
}

export class NotNullError extends DbError {
    override readonly name = "NotNullError";

    constructor(constraint: string | null) {
        super("A required field is missing", "23502", constraint, ErrorCode.NOT_NULL);
    }
}

export class CheckConstraintError extends DbError {
    override readonly name = "CheckConstraintError";

    constructor(constraint: string | null) {
        super("Value violates check constraint", "23514", constraint, ErrorCode.CHECK_CONSTRAINT);
    }
}

/** The database could not serve the query now; retrying later can succeed. */
export class DatabaseUnavailableError extends DbError {
    override readonly name = "DatabaseUnavailableError";

    constructor(message: string, pgCode: string | null) {
        super(message, pgCode, null, ErrorCode.SERVICE_UNAVAILABLE);
    }
}

const TRANSIENT_SQLSTATES = new Set(["53300", "57P01", "57P02", "57P03", "40001", "40P01"]);
const TRANSIENT_NETWORK_CODES = new Set([
    "ECONNREFUSED",
    "ECONNRESET",
    "ETIMEDOUT",
    "EPIPE",
    "ENOTFOUND",
    "EAI_AGAIN",
    "EHOSTUNREACH",
    "ENETUNREACH",
]);
const TRANSIENT_POOL_MESSAGES = [
    /timeout exceeded when trying to connect/iu,
    /connection terminated/iu,
];

function isTransientSqlState(code: string | undefined) {
    return code !== undefined && (code.startsWith("08") || TRANSIENT_SQLSTATES.has(code));
}

function isTransientConnectionFailure(error: Error) {
    const code = "code" in error && typeof error.code === "string" ? error.code : undefined;
    if (code !== undefined && TRANSIENT_NETWORK_CODES.has(code)) return true;
    return TRANSIENT_POOL_MESSAGES.some((pattern) => pattern.test(error.message));
}

type ErrorFactory = (error: DatabaseError) => DbError;

const PostgresErrorHandlers: Record<string, ErrorFactory> = {
    "23503": (e) => new ForeignKeyError(e.constraint ?? null),
    "23505": (e) => new UniqueConstraintError(e.constraint ?? null),
    "23502": (e) => new NotNullError(e.constraint ?? null),
    "23514": (e) => new CheckConstraintError(e.constraint ?? null),
};

export function parseDbError(error: unknown): DbError {
    if (error instanceof DbError) return error;

    if (error instanceof DrizzleQueryError) {
        const cause = error.cause;

        if (cause instanceof DatabaseError) {
            const handler = cause.code ? PostgresErrorHandlers[cause.code] : undefined;

            if (handler) return handler(cause);

            if (isTransientSqlState(cause.code)) {
                return new DatabaseUnavailableError(
                    `Database unavailable: ${cause.message}`,
                    cause.code ?? null,
                );
            }

            return new DbError(
                `Database error: ${cause.message}`,
                cause.code ?? null,
                cause.constraint ?? null,
            );
        }

        if (cause instanceof Error && isTransientConnectionFailure(cause)) {
            return new DatabaseUnavailableError(`Database unavailable: ${cause.message}`, null);
        }

        // DrizzleQueryError's own message includes the query parameters; keep them out of telemetry.
        return new DbError(
            `Database query failed: ${cause instanceof Error ? cause.message : "unknown cause"}`,
            null,
            null,
        );
    }

    if (error instanceof DatabaseError && isTransientSqlState(error.code)) {
        return new DatabaseUnavailableError(
            `Database unavailable: ${error.message}`,
            error.code ?? null,
        );
    }

    if (error instanceof Error && isTransientConnectionFailure(error)) {
        return new DatabaseUnavailableError(`Database unavailable: ${error.message}`, null);
    }

    if (error instanceof DrizzleError || error instanceof Error) {
        return new DbError(error.message, null, null);
    }

    return new DbError("Unknown database error", null, null, ErrorCode.UNKNOWN);
}

/**
 * Executes a Drizzle query and wraps the result in a Result type.
 * Automatically catches DB errors and parses them into DbError objects.
 */
export async function dbQuery<T, E = never>(
    query: Promise<T>,
): Promise<ResultValue<T, DbError | E>> {
    try {
        const result = await query;
        return Result.ok(result);
    } catch (error) {
        if (error instanceof AppError) {
            return Result.err(error as E);
        }

        return Result.err(parseDbError(error));
    }
}
