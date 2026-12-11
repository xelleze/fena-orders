import { describe, expect, it } from "vitest";
import { basisPointsOf, divideHalfUp, isSerializableMinorUnits, MAX_SERIALIZABLE_MINOR_UNITS } from "./money";

describe("half-up integer division", () => {
    it.each([
        [0n, 1n, 0n],
        [1n, 2n, 1n],
        [3n, 2n, 2n],
        [5n, 2n, 3n],
        [49n, 100n, 0n],
        [50n, 100n, 1n],
        [149n, 100n, 1n],
        [150n, 100n, 2n],
        [2n, 3n, 1n],
        [1n, 3n, 0n],
    ])("%d / %d rounds to %d", (numerator, denominator, expected) => {
        expect(divideHalfUp(numerator, denominator)).toBe(expected);
    });

    it("stays exact far beyond the double-precision range", () => {
        const big = 10n ** 30n + 5n;
        expect(divideHalfUp(big, 10n)).toBe(10n ** 29n + 1n);
    });

    it.each([
        [-1n, 2n],
        [1n, 0n],
        [1n, -2n],
    ])("rejects %d / %d", (numerator, denominator) => {
        expect(() => divideHalfUp(numerator, denominator)).toThrow(RangeError);
    });
});

describe("basis points", () => {
    it.each([
        [40_000n, 1_000, 4_000n],
        [36_000n, 2_000, 7_200n],
        [1n, 2_000, 0n],
        [3n, 2_000, 1n],
        [5n, 1_000, 1n],
        [4n, 1_000, 0n],
        [499n, 2_000, 100n],
        [599n, 2_000, 120n],
        [699n, 2_300, 161n],
        [799n, 2_300, 184n],
        [0n, 2_300, 0n],
        [1n, 5_000, 1n],
        [12_345n, 0, 0n],
    ])("%d at %d bps is %d", (amount, bps, expected) => {
        expect(basisPointsOf(amount, bps)).toBe(expected);
    });

    it.each([-1, 1.5, Number.NaN])("rejects %d bps", (bps) => {
        expect(() => basisPointsOf(100n, bps)).toThrow(RangeError);
    });
});

describe("serializable minor units", () => {
    it("accepts zero through MAX_SAFE_INTEGER only", () => {
        expect(isSerializableMinorUnits(0n)).toBe(true);
        expect(isSerializableMinorUnits(MAX_SERIALIZABLE_MINOR_UNITS)).toBe(true);
        expect(isSerializableMinorUnits(MAX_SERIALIZABLE_MINOR_UNITS + 1n)).toBe(false);
        expect(isSerializableMinorUnits(-1n)).toBe(false);
    });
});
