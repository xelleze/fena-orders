import { BASIS_POINTS_PER_WHOLE } from "./reference";

/** The largest amount that still crosses the API exactly as a JSON number. */
export const MAX_SERIALIZABLE_MINOR_UNITS = BigInt(Number.MAX_SAFE_INTEGER);

const BASIS_POINTS = BigInt(BASIS_POINTS_PER_WHOLE);

export function divideHalfUp(numerator: bigint, denominator: bigint): bigint {
    if (numerator < 0n || denominator <= 0n) {
        throw new RangeError(
            "divideHalfUp expects a non-negative numerator and a positive denominator",
        );
    }
    return (numerator * 2n + denominator) / (denominator * 2n);
}

export function basisPointsOf(amountMinor: bigint, basisPoints: number): bigint {
    if (!Number.isInteger(basisPoints) || basisPoints < 0) {
        throw new RangeError("basis points must be a non-negative integer");
    }
    return divideHalfUp(amountMinor * BigInt(basisPoints), BASIS_POINTS);
}

export function isSerializableMinorUnits(amountMinor: bigint) {
    return amountMinor >= 0n && amountMinor <= MAX_SERIALIZABLE_MINOR_UNITS;
}
