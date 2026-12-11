import { AppError, ErrorCode, Result, type ResultValue } from "@orders/errors";

/** A stored amount JSON cannot carry exactly. It is a server-side data problem, never a client error. */
export class UnsafeMinorUnitsError extends AppError<typeof ErrorCode.INTERNAL> {
    override readonly name = "UnsafeMinorUnitsError";

    constructor() {
        super(
            ErrorCode.INTERNAL,
            "A stored amount exceeds the range JSON numbers represent exactly",
        );
    }
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);

export function serializeMinorUnits(amount: bigint): ResultValue<number, UnsafeMinorUnitsError> {
    if (amount > MAX_SAFE || amount < MIN_SAFE) return Result.err(new UnsafeMinorUnitsError());
    return Result.ok(Number(amount));
}

export function serializeOptionalMinorUnits(
    amount: bigint | null,
): ResultValue<number | null, UnsafeMinorUnitsError> {
    return amount === null ? Result.ok(null) : serializeMinorUnits(amount);
}
