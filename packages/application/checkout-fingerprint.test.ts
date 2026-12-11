import { calculateCheckout, type CheckoutBreakdown, type PricingLineInput } from "@orders/domain/checkout-pricing";
import { parseDecimal } from "@orders/domain/decimal";
import type { ExchangeRateSnapshot } from "@orders/domain/fx";
import { resolveUnitPrice } from "@orders/domain/price-resolution";
import { describe, expect, it } from "vitest";
import { canonicalJson, checkoutFingerprint } from "./checkout-fingerprint";

function snapshot(overrides: Partial<ExchangeRateSnapshot> = {}): ExchangeRateSnapshot {
    return {
        rate: parseDecimal("1.15") ?? { units: 0n, scale: 0 },
        provider: "simulated",
        observedAt: new Date("2026-12-11T00:00:00Z"),
        ...overrides,
    };
}

function breakdown(
    options: {
        rate?: ExchangeRateSnapshot;
        quantity?: number;
        codes?: string[];
        sourceGbp?: bigint;
        name?: string;
        country?: "GB" | "IE";
        tableEur?: bigint;
    } = {},
): CheckoutBreakdown {
    const converted = resolveUnitPrice(
        { GBP: options.sourceGbp ?? 25_900n, EUR: null },
        "EUR",
        options.rate ?? snapshot(),
    );
    if (!converted.ok) throw new Error("expected a price");
    const lines: PricingLineInput[] = [
        {
            productId: "chair",
            name: options.name ?? "Chair",
            category: "furniture",
            quantity: options.quantity ?? 1,
            price: converted.price,
        },
        {
            productId: "table",
            name: "Table",
            category: "furniture",
            quantity: 1,
            price: { kind: "explicit", currency: "EUR", unitPriceMinor: options.tableEur ?? 57_900n },
        },
    ];
    const result = calculateCheckout({
        deliveryCountry: options.country ?? "IE",
        currency: "EUR",
        lines,
        couponCodes: options.codes ?? ["FURN15", "NOPE"],
        coupons: [
            {
                id: "0196f0c0-0000-7000-8000-000000000001",
                code: "FURN15",
                category: "furniture",
                discountRateBps: 1_500,
                expired: false,
                redeemedByCustomer: false,
            },
        ],
    });
    if (!result.ok) throw new Error(result.failure.kind);
    return result.breakdown;
}

describe("canonical JSON", () => {
    it("sorts keys at every depth and ignores insertion order", () => {
        expect(canonicalJson({ b: 1, a: { d: [2, { z: true, y: null }], c: "x" } })).toBe(
            '{"a":{"c":"x","d":[2,{"y":null,"z":true}]},"b":1}',
        );
        expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
    });

    it("writes bigints as decimal strings", () => {
        expect(canonicalJson({ amount: 12_345_678_901_234_567_890n })).toBe('{"amount":"12345678901234567890"}');
    });

    it.each([[1.5], [Number.NaN], [undefined], [new Date(0)], [Number.MAX_SAFE_INTEGER + 1]])("rejects %s", (value) => {
        expect(() => canonicalJson({ value })).toThrow();
    });
});

describe("checkout fingerprint", () => {
    it("is a versioned SHA-256 digest", () => {
        expect(checkoutFingerprint("syn-cus-002", breakdown())).toMatch(/^v2:[0-9a-f]{64}$/u);
    });

    it("is stable for the same inputs", () => {
        expect(checkoutFingerprint("syn-cus-002", breakdown())).toBe(checkoutFingerprint("syn-cus-002", breakdown()));
    });

    it("ignores when and from which provider the same rate was observed", () => {
        const later = snapshot({ provider: "frankfurter", observedAt: new Date("2026-12-09T00:00:00Z") });
        expect(checkoutFingerprint("c", breakdown({ rate: later }))).toBe(checkoutFingerprint("c", breakdown()));
    });

    it("ignores display names", () => {
        expect(checkoutFingerprint("c", breakdown({ name: "Renamed chair" }))).toBe(
            checkoutFingerprint("c", breakdown()),
        );
    });

    it("gives different customers with identical baskets different fingerprints", () => {
        expect(checkoutFingerprint("syn-cus-001", breakdown())).not.toBe(
            checkoutFingerprint("syn-cus-002", breakdown()),
        );
    });

    it.each([
        ["the customer", () => checkoutFingerprint("other", breakdown())],
        ["a quantity", () => checkoutFingerprint("c", breakdown({ quantity: 2 }))],
        [
            "the exchange rate",
            () =>
                checkoutFingerprint(
                    "c",
                    breakdown({ rate: snapshot({ rate: parseDecimal("1.16") ?? { units: 0n, scale: 0 } }) }),
                ),
        ],
        ["an ignored coupon", () => checkoutFingerprint("c", breakdown({ codes: ["FURN15"] }))],
        ["the applied coupons", () => checkoutFingerprint("c", breakdown({ codes: ["NOPE"] }))],
        ["the source price", () => checkoutFingerprint("c", breakdown({ sourceGbp: 26_000n }))],
        ["an explicit price", () => checkoutFingerprint("c", breakdown({ tableEur: 58_000n }))],
        ["the delivery country", () => checkoutFingerprint("c", breakdown({ country: "GB" }))],
    ])("changes with %s", (_, fingerprint) => {
        expect(fingerprint()).not.toBe(checkoutFingerprint("c", breakdown()));
    });
});
