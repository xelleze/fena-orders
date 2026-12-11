import { describe, expect, it } from "vitest";
import { type Decimal, parseDecimal } from "./decimal";
import {
    convertMinorUnits,
    FX_REFRESH_AFTER_MS,
    isAcceptableObservation,
    isDueForRefresh,
    observationAgeDays,
} from "./fx";

function rate(text: string): Decimal {
    const parsed = parseDecimal(text);
    if (parsed === undefined) throw new Error(`bad rate ${text}`);
    return parsed;
}

describe("currency conversion", () => {
    it.each([
        ["1.15", 1_000n, 1_150n],
        ["1.15", 25_900n, 29_785n],
        ["1.15", 1n, 1n],
        ["1.15", 3n, 3n],
        ["1.15", 10n, 12n],
        ["1.5", 1n, 2n],
        ["1.199", 1_000n, 1_199n],
        ["1.10000000000000000001", 100n, 110n],
    ])("GBP→EUR at %s converts %d to %d", (text, amount, expected) => {
        expect(convertMinorUnits(amount, rate(text), "GBP_TO_EUR")).toBe(expected);
    });

    it.each([
        ["1.15", 1_150n, 1_000n],
        ["1.15", 29_900n, 26_000n],
        ["1.15", 1_000n, 870n],
        ["1.15", 23n, 20n],
        ["4", 2n, 1n],
        ["4", 1n, 0n],
        ["1.199", 1_199n, 1_000n],
    ])("EUR→GBP at %s converts %d to %d using the same canonical rate", (text, amount, expected) => {
        expect(convertMinorUnits(amount, rate(text), "EUR_TO_GBP")).toBe(expected);
    });

    it("never pre-rounds a reciprocal", () => {
        const amount = 1_000_000_000n;
        expect(convertMinorUnits(amount, rate("1.15"), "EUR_TO_GBP")).toBe(869_565_217n);
        expect(convertMinorUnits(amount, rate("0.8696"), "GBP_TO_EUR")).not.toBe(869_565_217n);
    });
});

describe("FX freshness policy", () => {
    const now = new Date("2026-12-11T15:30:00.000Z");

    it.each([
        ["2026-12-11T00:00:00Z", 0, true],
        ["2026-12-10T23:59:59Z", 1, true],
        ["2026-12-04T00:00:00Z", 7, true],
        ["2026-12-03T23:59:59Z", 8, false],
        ["2026-12-12T00:00:00Z", -1, false],
    ])("an observation at %s is %d days old (acceptable: %s)", (observed, days, acceptable) => {
        const observedAt = new Date(observed);
        expect(observationAgeDays(observedAt, now)).toBe(days);
        expect(isAcceptableObservation(observedAt, now)).toBe(acceptable);
    });

    it("counts calendar days in UTC, not 24-hour periods", () => {
        const observedAt = new Date("2026-12-04T00:00:00Z");
        expect(isAcceptableObservation(observedAt, new Date("2026-12-11T23:59:59.999Z"))).toBe(true);
        expect(isAcceptableObservation(observedAt, new Date("2026-12-12T00:00:00.000Z"))).toBe(false);
    });

    it("is due for refresh at exactly six hours after retrieval", () => {
        const retrievedAt = new Date("2026-12-11T06:00:00.000Z");
        expect(isDueForRefresh(retrievedAt, new Date(retrievedAt.getTime() + FX_REFRESH_AFTER_MS - 1))).toBe(false);
        expect(isDueForRefresh(retrievedAt, new Date(retrievedAt.getTime() + FX_REFRESH_AFTER_MS))).toBe(true);
    });
});
