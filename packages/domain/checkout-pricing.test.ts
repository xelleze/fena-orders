import { describe, expect, it } from "vitest";
import {
    calculateCheckout,
    type CheckoutPricingInput,
    type CouponCandidate,
    type PricingLineInput,
} from "./checkout-pricing";
import { parseDecimal } from "./decimal";
import type { ExchangeRateSnapshot } from "./fx";
import { resolveUnitPrice } from "./price-resolution";
import type { Currency, DeliveryCountry, ProductCategory } from "./reference";

function line(
    productId: string,
    unitPriceMinor: bigint,
    options: { quantity?: number; category?: ProductCategory | null; currency?: Currency } = {},
): PricingLineInput {
    return {
        productId,
        name: `Product ${productId}`,
        category: options.category === undefined ? "furniture" : options.category,
        quantity: options.quantity ?? 1,
        price: { kind: "explicit", currency: options.currency ?? "GBP", unitPriceMinor },
    };
}

function coupon(code: string, discountRateBps: number, overrides: Partial<CouponCandidate> = {}): CouponCandidate {
    return {
        id: `id-${code}`,
        code,
        category: null,
        discountRateBps,
        expired: false,
        redeemedByCustomer: false,
        ...overrides,
    };
}

function price(
    lines: PricingLineInput[],
    options: { country?: DeliveryCountry; currency?: Currency; coupons?: CouponCandidate[]; codes?: string[] } = {},
) {
    const coupons = options.coupons ?? [];
    const input: CheckoutPricingInput = {
        deliveryCountry: options.country ?? "GB",
        currency: options.currency ?? "GBP",
        lines,
        couponCodes: options.codes ?? coupons.map((entry) => entry.code).toSorted(),
        coupons,
    };
    return calculateCheckout(input);
}

function breakdownOf(result: ReturnType<typeof price>) {
    if (!result.ok) throw new Error(`pricing failed: ${result.failure.kind}`);
    return result.breakdown;
}

function expectIdentities(result: ReturnType<typeof price>) {
    const breakdown = breakdownOf(result);
    const { totals } = breakdown;
    for (const entry of breakdown.lines) {
        expect(entry.subtotalMinor).toBe(entry.price.unitPriceMinor * BigInt(entry.quantity));
        expect(entry.discountMinor).toBeLessThanOrEqual(entry.subtotalMinor);
        expect(entry.netMinor).toBe(entry.subtotalMinor - entry.discountMinor);
        expect(entry.totalMinor).toBe(entry.netMinor + entry.vatMinor);
        let before = entry.subtotalMinor;
        entry.discounts.forEach((discount, index) => {
            expect(discount.position).toBe(index + 1);
            expect(discount.amountBeforeMinor).toBe(before);
            expect(discount.amountAfterMinor).toBe(discount.amountBeforeMinor - discount.discountMinor);
            before = discount.amountAfterMinor;
        });
        expect(before).toBe(entry.netMinor);
    }
    expect(totals.discountedSubtotalMinor).toBe(totals.subtotalMinor - totals.discountMinor);
    expect(totals.vatMinor).toBe(totals.productVatMinor + totals.shippingVatMinor);
    expect(totals.totalMinor).toBe(totals.discountedSubtotalMinor + totals.shippingMinor + totals.vatMinor);
    expect(totals.productVatMinor).toBe(breakdown.lines.reduce((sum, entry) => sum + entry.vatMinor, 0n));
    return breakdown;
}

describe("checkout pricing", () => {
    it("prices the reference order: £150 + £250 with a general 10% coupon in GB", () => {
        const breakdown = expectIdentities(
            price([line("A", 15_000n), line("B", 25_000n)], { coupons: [coupon("WELCOME10", 1_000)] }),
        );

        expect(breakdown.totals).toEqual({
            subtotalMinor: 40_000n,
            discountMinor: 4_000n,
            discountedSubtotalMinor: 36_000n,
            shippingMinor: 0n,
            shippingVatMinor: 0n,
            productVatMinor: 7_200n,
            vatMinor: 7_200n,
            totalMinor: 43_200n,
        });
        expect(breakdown.vatRateBps).toBe(2_000);
        expect(breakdown.appliedCoupons).toEqual([
            {
                couponId: "id-WELCOME10",
                code: "WELCOME10",
                category: null,
                discountRateBps: 1_000,
                position: 1,
                discountMinor: 4_000n,
            },
        ]);
        expect(breakdown.lines.map((entry) => entry.discounts[0])).toEqual([
            expect.objectContaining({ amountBeforeMinor: 15_000n, discountMinor: 1_500n, amountAfterMinor: 13_500n }),
            expect.objectContaining({ amountBeforeMinor: 25_000n, discountMinor: 2_500n, amountAfterMinor: 22_500n }),
        ]);
    });

    it("rounds each line's VAT half-up before summing", () => {
        const breakdown = expectIdentities(price([line("A", 3n), line("B", 3n), line("C", 1n)]));
        expect(breakdown.lines.map((entry) => entry.vatMinor)).toEqual([1n, 1n, 0n]);
        expect(breakdown.totals.productVatMinor).toBe(2n);
    });

    it("rounds a stacked discount half-up on the remaining amount", () => {
        const breakdown = expectIdentities(
            price([line("A", 15n)], { coupons: [coupon("A10", 1_000), coupon("B10", 1_000)] }),
        );
        const [entry] = breakdown.lines;
        expect(entry?.discounts.map((discount) => [discount.amountBeforeMinor, discount.discountMinor])).toEqual([
            [15n, 2n],
            [13n, 1n],
        ]);
        expect(entry?.netMinor).toBe(12n);
        expect(entry?.vatMinor).toBe(2n);
    });

    it("stacks coupons in ascending code order regardless of input order", () => {
        const coupons = [coupon("ZED50", 5_000), coupon("ALPHA10", 1_000)];
        const breakdown = expectIdentities(price([line("A", 10_001n)], { coupons, codes: ["ALPHA10", "ZED50"] }));
        expect(breakdown.lines[0]?.discounts.map((entry) => [entry.couponCode, entry.discountMinor])).toEqual([
            ["ALPHA10", 1_000n],
            ["ZED50", 4_501n],
        ]);
        expect(breakdown.appliedCoupons.map((entry) => [entry.code, entry.position])).toEqual([
            ["ALPHA10", 1],
            ["ZED50", 2],
        ]);
    });

    it("matches categories exactly and general coupons to every line, including uncategorized", () => {
        const breakdown = expectIdentities(
            price(
                [
                    line("chair", 10_000n),
                    line("tv", 20_000n, { category: "electronics" }),
                    line("wrap", 300n, { category: null }),
                ],
                { coupons: [coupon("FURN15", 1_500, { category: "furniture" }), coupon("GEN10", 1_000)] },
            ),
        );
        const codesByLine = breakdown.lines.map((entry) => [entry.productId, entry.discounts.map((d) => d.couponCode)]);
        expect(codesByLine).toEqual([
            ["chair", ["FURN15", "GEN10"]],
            ["tv", ["GEN10"]],
            ["wrap", ["GEN10"]],
        ]);
        expect(breakdown.lines[0]?.discounts.map((entry) => entry.position)).toEqual([1, 2]);
        expect(breakdown.lines[1]?.discounts.map((entry) => entry.position)).toEqual([1]);
    });

    it("reports every ignored coupon with its reason", () => {
        const result = price([line("chair", 10_000n)], {
            codes: ["EXPIRED", "GONE", "MISSING", "NOTECH", "ODDRATE", "OK"],
            coupons: [
                coupon("EXPIRED", 1_000, { expired: true }),
                coupon("GONE", 1_000, { redeemedByCustomer: true }),
                coupon("NOTECH", 2_000, { category: "electronics" }),
                coupon("ODDRATE", 10_000),
                coupon("OK", 1_000),
            ],
        });
        const breakdown = expectIdentities(result);
        expect(breakdown.ignoredCoupons).toEqual([
            { code: "EXPIRED", reason: "expired" },
            { code: "GONE", reason: "already_redeemed" },
            { code: "MISSING", reason: "unknown" },
            { code: "NOTECH", reason: "no_matching_products" },
            { code: "ODDRATE", reason: "invalid_rate" },
        ]);
        expect(breakdown.appliedCoupons.map((entry) => entry.code)).toEqual(["OK"]);
    });

    it("prefers expired over already redeemed when both apply", () => {
        const breakdown = breakdownOf(
            price([line("A", 100n)], { coupons: [coupon("OLD", 1_000, { expired: true, redeemedByCustomer: true })] }),
        );
        expect(breakdown.ignoredCoupons).toEqual([{ code: "OLD", reason: "expired" }]);
    });

    it.each([0, -1, 1.5, 10_001])("treats a %d bps rate as invalid", (rate) => {
        const breakdown = breakdownOf(price([line("A", 100n)], { coupons: [coupon("X", rate)] }));
        expect(breakdown.ignoredCoupons).toEqual([{ code: "X", reason: "invalid_rate" }]);
    });

    it("keeps a zero-priced product valid and ignores a coupon matching only that product", () => {
        const breakdown = expectIdentities(
            price([line("cable", 0n, { category: "electronics" }), line("A", 1_000n)], {
                coupons: [coupon("TECH20", 2_000, { category: "electronics" })],
            }),
        );
        expect(breakdown.lines[0]).toMatchObject({ subtotalMinor: 0n, discountMinor: 0n, netMinor: 0n, vatMinor: 0n });
        expect(breakdown.lines.flatMap((entry) => entry.discounts)).toEqual([]);
        expect(breakdown.appliedCoupons).toEqual([]);
        expect(breakdown.ignoredCoupons).toEqual([{ code: "TECH20", reason: "no_monetary_benefit" }]);
    });

    it("ignores a coupon whose discount rounds to zero on every line", () => {
        const breakdown = expectIdentities(price([line("A", 4n), line("B", 2n)], { coupons: [coupon("TEN", 1_000)] }));
        expect(breakdown.appliedCoupons).toEqual([]);
        expect(breakdown.ignoredCoupons).toEqual([{ code: "TEN", reason: "no_monetary_benefit" }]);
        expect(breakdown.lines.flatMap((entry) => entry.discounts)).toEqual([]);
        expect(breakdown.totals.discountMinor).toBe(0n);
    });

    it("keeps a coupon applied when it discounts one line even if it rounds to zero on another", () => {
        const breakdown = expectIdentities(
            price([line("A", 4n), line("B", 1_000n)], { coupons: [coupon("TEN", 1_000)] }),
        );
        expect(breakdown.appliedCoupons).toEqual([
            expect.objectContaining({ code: "TEN", position: 1, discountMinor: 100n }),
        ]);
        expect(breakdown.ignoredCoupons).toEqual([]);
        expect(breakdown.lines.map((entry) => entry.discounts.map((discount) => discount.discountMinor))).toEqual([
            [0n],
            [100n],
        ]);
    });

    it("decides benefit after stacking and closes the gap a dropped coupon leaves in the positions", () => {
        const breakdown = expectIdentities(
            price([line("A", 5n)], { coupons: [coupon("A10", 1_000), coupon("B10", 1_000), coupon("C50", 5_000)] }),
        );
        expect(
            breakdown.lines[0]?.discounts.map((entry) => [entry.couponCode, entry.position, entry.discountMinor]),
        ).toEqual([
            ["A10", 1, 1n],
            ["C50", 2, 2n],
        ]);
        expect(breakdown.appliedCoupons.map((entry) => [entry.code, entry.position, entry.discountMinor])).toEqual([
            ["A10", 1, 1n],
            ["C50", 2, 2n],
        ]);
        expect(breakdown.ignoredCoupons).toEqual([{ code: "B10", reason: "no_monetary_benefit" }]);
        expect(breakdown.lines[0]?.netMinor).toBe(2n);
    });

    it.each([
        ["expired", { expired: true }],
        ["already_redeemed", { redeemedByCustomer: true }],
        ["no_matching_products", { category: "electronics" as const }],
    ])("reports %s before no_monetary_benefit", (reason, overrides) => {
        const breakdown = breakdownOf(price([line("A", 4n)], { coupons: [coupon("TEN", 1_000, overrides)] }));
        expect(breakdown.ignoredCoupons).toEqual([{ code: "TEN", reason }]);
    });

    it("reports unknown and invalid_rate before no_monetary_benefit", () => {
        const breakdown = breakdownOf(
            price([line("A", 4n)], { codes: ["MISSING", "ZERO"], coupons: [coupon("ZERO", 0)] }),
        );
        expect(breakdown.ignoredCoupons).toEqual([
            { code: "MISSING", reason: "unknown" },
            { code: "ZERO", reason: "invalid_rate" },
        ]);
    });

    it.each([
        ["a single coupon rounding the last unit away", [line("A", 1n)], [coupon("HALF", 5_000)]],
        ["stacked coupons", [line("B", 3n)], [coupon("A60", 6_000), coupon("B60", 6_000)]],
    ])("rejects %s making a paid line free", (_, lines, coupons) => {
        expect(price(lines, { coupons })).toEqual({
            ok: false,
            failure: { kind: "coupon_combination_rejected", productId: lines[0]?.productId },
        });
    });

    it.each([
        ["GB", "GBP", 9_999n, 499n, 100n],
        ["GB", "GBP", 10_000n, 0n, 0n],
        ["GB", "EUR", 11_999n, 599n, 120n],
        ["GB", "EUR", 12_000n, 0n, 0n],
        ["IE", "GBP", 9_999n, 699n, 161n],
        ["IE", "GBP", 10_000n, 0n, 0n],
        ["IE", "EUR", 11_999n, 799n, 184n],
        ["IE", "EUR", 12_000n, 0n, 0n],
    ] as const)(
        "%s/%s with %d net pays %d shipping and %d shipping VAT",
        (country, currency, net, shipping, shippingVat) => {
            const breakdown = expectIdentities(price([line("A", net, { currency })], { country, currency }));
            expect(breakdown.totals.shippingMinor).toBe(shipping);
            expect(breakdown.totals.shippingVatMinor).toBe(shippingVat);
            expect(breakdown.vatRateBps).toBe(country === "GB" ? 2_000 : 2_300);
        },
    );

    it("measures the free-shipping threshold after discounts", () => {
        const discounted = expectIdentities(price([line("A", 11_000n)], { coupons: [coupon("TEN", 1_000)] }));
        expect(discounted.totals.discountedSubtotalMinor).toBe(9_900n);
        expect(discounted.totals.shippingMinor).toBe(499n);
    });

    it("never discounts shipping", () => {
        const breakdown = expectIdentities(price([line("A", 1_000n)], { coupons: [coupon("TEN", 1_000)] }));
        expect(breakdown.totals).toMatchObject({ discountMinor: 100n, shippingMinor: 499n, shippingVatMinor: 100n });
        expect(breakdown.totals.totalMinor).toBe(900n + 180n + 499n + 100n);
    });

    it("prices an IE/EUR order with 23% VAT", () => {
        const breakdown = expectIdentities(
            price([line("A", 5_000n, { currency: "EUR", quantity: 3 })], { country: "IE", currency: "EUR" }),
        );
        expect(breakdown.totals).toMatchObject({
            subtotalMinor: 15_000n,
            productVatMinor: 3_450n,
            shippingMinor: 0n,
            totalMinor: 18_450n,
        });
    });

    it("accepts a payable total of exactly 10,000,000 minor units and rejects one more", () => {
        expect(breakdownOf(price([line("A", 8_333_333n)])).totals.totalMinor).toBe(10_000_000n);
        expect(price([line("A", 8_333_334n)])).toEqual({ ok: false, failure: { kind: "order_total_exceeded" } });
    });

    it("validates serialization bounds independently of the order limit", () => {
        const huge = 2n ** 52n;
        expect(price([line("A", huge, { quantity: 2 })])).toEqual({
            ok: false,
            failure: { kind: "amount_out_of_range" },
        });
        expect(price([line("A", 2n ** 53n)])).toEqual({
            ok: false,
            failure: { kind: "unit_price_out_of_range", productId: "A" },
        });
    });

    it("carries converted prices through unchanged", () => {
        const rate: ExchangeRateSnapshot = {
            rate: parseDecimal("1.15") ?? { units: 0n, scale: 0 },
            provider: "simulated",
            observedAt: new Date("2026-12-11T00:00:00Z"),
        };
        const resolution = resolveUnitPrice({ GBP: 25_900n, EUR: null }, "EUR", rate);
        if (!resolution.ok) throw new Error("expected a price");
        const breakdown = expectIdentities(
            price(
                [{ productId: "chair", name: "Chair", category: "furniture", quantity: 2, price: resolution.price }],
                {
                    currency: "EUR",
                },
            ),
        );
        expect(breakdown.lines[0]?.subtotalMinor).toBe(59_570n);
        expect(breakdown.lines[0]?.price).toBe(resolution.price);
    });

    it("keeps the schema's arithmetic identities across many generated orders", () => {
        let seed = 7;
        const next = (limit: number) => {
            seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
            return seed % limit;
        };
        const categories: (ProductCategory | null)[] = ["furniture", "electronics", null];
        for (let run = 0; run < 300; run += 1) {
            const lines = Array.from({ length: 1 + next(6) }, (_, index) =>
                line(`P${index}`, BigInt(1 + next(20_000)), {
                    quantity: 1 + next(5),
                    category: categories[next(3)] ?? null,
                }),
            );
            const coupons = [coupon("A", 1 + next(5_000)), coupon("B", 1 + next(3_000), { category: "furniture" })];
            const result = price(lines, { country: next(2) === 0 ? "GB" : "IE", coupons });
            if (result.ok) expectIdentities(result);
            else expect(result.failure.kind).toBe("coupon_combination_rejected");
        }
    });
});
