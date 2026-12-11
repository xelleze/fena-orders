import { describe, expect, it } from "vitest";
import { parseDecimal } from "./decimal";
import type { ExchangeRateSnapshot } from "./fx";
import { needsExchangeRate, resolveUnitPrice } from "./price-resolution";

const snapshot: ExchangeRateSnapshot = {
    rate: parseDecimal("1.15") ?? { units: 0n, scale: 0 },
    provider: "simulated",
    observedAt: new Date("2026-12-11T00:00:00Z"),
};

describe("unit price resolution", () => {
    it("prefers the explicit price and needs no rate", () => {
        const prices = { GBP: 49_900n, EUR: 57_900n };
        expect(needsExchangeRate(prices, "EUR")).toBe(false);
        expect(resolveUnitPrice(prices, "EUR")).toEqual({
            ok: true,
            price: { kind: "explicit", currency: "EUR", unitPriceMinor: 57_900n },
        });
    });

    it("treats an explicit zero as a real price", () => {
        const prices = { GBP: 0n, EUR: null };
        expect(needsExchangeRate(prices, "GBP")).toBe(false);
        expect(resolveUnitPrice(prices, "GBP")).toEqual({
            ok: true,
            price: { kind: "explicit", currency: "GBP", unitPriceMinor: 0n },
        });
    });

    it("converts from the other currency and keeps the conversion facts", () => {
        const prices = { GBP: 25_900n, EUR: null };
        expect(needsExchangeRate(prices, "EUR")).toBe(true);
        expect(resolveUnitPrice(prices, "EUR", snapshot)).toEqual({
            ok: true,
            price: {
                kind: "converted",
                currency: "EUR",
                unitPriceMinor: 29_785n,
                sourceCurrency: "GBP",
                sourceUnitPriceMinor: 25_900n,
                direction: "GBP_TO_EUR",
                exchangeRate: snapshot,
            },
        });
    });

    it("converts EUR-only prices to GBP with the same canonical rate", () => {
        const result = resolveUnitPrice({ GBP: null, EUR: 29_900n }, "GBP", snapshot);
        expect(result.ok && result.price.kind === "converted" && result.price.direction).toBe("EUR_TO_GBP");
        expect(result.ok && result.price.unitPriceMinor).toBe(26_000n);
    });

    it("reports a missing rate and a missing price separately", () => {
        expect(resolveUnitPrice({ GBP: null, EUR: 29_900n }, "GBP")).toEqual({
            ok: false,
            reason: "fx_unavailable",
        });
        expect(resolveUnitPrice({ GBP: null, EUR: null }, "GBP", snapshot)).toEqual({ ok: false, reason: "no_price" });
        expect(needsExchangeRate({ GBP: null, EUR: null }, "GBP")).toBe(false);
    });
});
