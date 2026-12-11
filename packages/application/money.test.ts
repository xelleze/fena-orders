import { describe, expect, it } from "vitest";
import { serializeMinorUnits, serializeOptionalMinorUnits, UnsafeMinorUnitsError } from "./money";

describe("monetary serialization", () => {
    it.each([0n, 1n, 49_900n, BigInt(Number.MAX_SAFE_INTEGER), BigInt(Number.MIN_SAFE_INTEGER)])(
        "converts %d exactly",
        (amount) => {
            const result = serializeMinorUnits(amount);

            expect(result).toEqual({ ok: true, value: Number(amount) });
            expect(result.ok && BigInt(result.value)).toBe(amount);
        },
    );

    it.each([BigInt(Number.MAX_SAFE_INTEGER) + 1n, BigInt(Number.MIN_SAFE_INTEGER) - 1n, 2n ** 63n - 1n])(
        "refuses %d instead of rounding it",
        (amount) => {
            const result = serializeMinorUnits(amount);

            expect(result.ok).toBe(false);
            expect(!result.ok && result.error).toBeInstanceOf(UnsafeMinorUnitsError);
        },
    );

    it("keeps a missing price distinct from zero", () => {
        expect(serializeOptionalMinorUnits(null)).toEqual({ ok: true, value: null });
        expect(serializeOptionalMinorUnits(0n)).toEqual({ ok: true, value: 0 });
    });
});
