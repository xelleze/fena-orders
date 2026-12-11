import { describe, expect, it } from "vitest";
import { formatDecimal, parseDecimal, parsePositiveDecimal } from "./decimal";

describe("exact decimals", () => {
    it.each([
        ["1.15", 115n, 2],
        ["1.150000", 115n, 2],
        ["1", 1n, 0],
        ["0.000001", 1n, 6],
        ["1.2e0", 12n, 1],
        ["1.15E+1", 115n, 1],
        ["115e-2", 115n, 2],
        ["12e2", 1200n, 0],
        ["1.10000000000000000001", 110_000_000_000_000_000_001n, 20],
    ])("parses %j exactly", (text, units, scale) => {
        expect(parseDecimal(text)).toEqual({ units, scale });
    });

    it.each(["", "-1.15", "+1", ".5", "1.", "1,15", "0x10", "Infinity", "NaN", " 1", "1e999", "9".repeat(65)])(
        "rejects %j",
        (text) => expect(parseDecimal(text)).toBeUndefined(),
    );

    it.each(["1.15", "1", "0.000001", "1.10000000000000000001", "0"])("formats %j canonically", (text) => {
        const parsed = parseDecimal(text);
        expect(parsed).toBeDefined();
        expect(formatDecimal(parsed ?? { units: 0n, scale: 0 })).toBe(text);
    });

    it("normalizes trailing zeros so equal rates format identically", () => {
        const a = parseDecimal("1.1500");
        const b = parseDecimal("115e-2");
        expect(a).toEqual(b);
        expect(formatDecimal(a ?? { units: 0n, scale: 0 })).toBe("1.15");
    });

    it("treats zero as not positive", () => {
        expect(parsePositiveDecimal("0.000")).toBeUndefined();
        expect(parsePositiveDecimal("0.001")).toEqual({ units: 1n, scale: 3 });
    });
});
