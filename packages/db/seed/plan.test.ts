import { normalizeCouponCodes } from "@orders/domain/checkout-input";
import { describe, expect, it } from "vitest";
import { readSeedSource, SYNTHETIC_SEED_DIRECTORY } from "./index";
import { planSeed, type SeedSource } from "./plan";

function customer(overrides: Record<string, unknown> = {}) {
    return {
        id: "cus-1",
        name: "Ada Lovelace",
        email: "ada@example.com",
        deliveryCountry: "GB",
        orderCurrency: "GBP",
        completedOrdersCount: 0,
        abandonedOrdersCount: 0,
        discountCoupons: [],
        ...overrides,
    };
}

function coupon(overrides: Record<string, unknown> = {}) {
    return { code: "WELCOME10", expired: false, discountPercentage: 10, category: null, ...overrides };
}

function product(overrides: Record<string, unknown> = {}) {
    return {
        id: "prd-1",
        name: "Oak chair",
        shortDescription: "A chair.",
        inStock: 3,
        allowSellingWhenOutOfStock: false,
        category: "furniture",
        priceList: { gbpMinor: 4_999, eurMinor: 5_799 },
        ...overrides,
    };
}

function problemsOf(source: SeedSource) {
    const plan = planSeed(source);
    if (plan.ok) throw new Error("expected the seed to be rejected");
    return plan.error;
}

describe("planSeed", () => {
    it("accepts the synthetic fixtures and covers every documented case", async () => {
        const plan = planSeed(await readSeedSource(SYNTHETIC_SEED_DIRECTORY));
        if (!plan.ok) throw new Error(JSON.stringify(plan.error));
        const { customers, products, coupons } = plan.value;

        const combinations = new Set(customers.map((c) => `${c.deliveryCountry}/${c.orderCurrency}`));
        expect(combinations).toEqual(new Set(["GB/GBP", "GB/EUR", "IE/EUR", "IE/GBP"]));
        expect(customers.every((c) => c.email === c.email.trim())).toBe(true);

        expect(products.some((p) => p.priceGbpMinor === null)).toBe(true);
        expect(products.some((p) => p.priceEurMinor === null)).toBe(true);
        expect(products.some((p) => p.priceGbpMinor === 0n || p.priceEurMinor === 0n)).toBe(true);
        expect(products.some((p) => p.inStock < 0 && p.allowSellingWhenOutOfStock)).toBe(true);
        expect(products.some((p) => p.inStock === 0 && !p.allowSellingWhenOutOfStock)).toBe(true);
        expect(new Set(products.map((p) => p.category))).toEqual(new Set(["furniture", "electronics", null]));

        expect(coupons.some((c) => c.expired)).toBe(true);
        expect(coupons.some((c) => c.category === null)).toBe(true);
        expect(coupons.some((c) => c.discountRateBps % 100 !== 0)).toBe(true);
        expect(new Set(coupons.map((c) => c.code)).size).toBe(coupons.length);
    });

    it("trims emails, normalizes coupon codes and converts percentages to basis points", () => {
        const plan = planSeed({
            customers: [
                customer({
                    email: "  Ada@Example.com ",
                    discountCoupons: [
                        coupon({ code: " welcome10 " }),
                        coupon({ code: "loyal", discountPercentage: 12.5 }),
                    ],
                }),
            ],
            products: [product({ priceList: { gbpMinor: 0 } })],
        });
        if (!plan.ok) throw new Error(JSON.stringify(plan.error));

        expect(plan.value.customers[0]?.email).toBe("Ada@Example.com");
        expect(plan.value.coupons).toEqual([
            { code: "WELCOME10", discountRateBps: 1_000, category: null, expired: false },
            { code: "LOYAL", discountRateBps: 1_250, category: null, expired: false },
        ]);
        expect(plan.value.products[0]).toMatchObject({ priceGbpMinor: 0n, priceEurMinor: null });
    });

    it("merges identical coupons held by several customers", () => {
        const plan = planSeed({
            customers: [
                customer({ discountCoupons: [coupon()] }),
                customer({ id: "cus-2", email: "grace@example.com", discountCoupons: [coupon({ code: "Welcome10" })] }),
            ],
            products: [],
        });

        expect(plan.ok && plan.value.coupons).toHaveLength(1);
    });

    it("reports conflicting definitions of the same normalized coupon code instead of choosing one", () => {
        const problems = problemsOf({
            customers: [
                customer({ discountCoupons: [coupon()] }),
                customer({
                    id: "cus-2",
                    email: "grace@example.com",
                    discountCoupons: [coupon({ code: "welcome10", discountPercentage: 15 })],
                }),
            ],
            products: [],
        });

        expect(problems).toEqual([
            expect.objectContaining({ record: "coupon WELCOME10", message: expect.stringContaining("conflicting") }),
        ]);
    });

    it("reports emails that collide after normalization", () => {
        const problems = problemsOf({
            customers: [customer(), customer({ id: "cus-2", email: " ADA@example.COM" })],
            products: [],
        });

        expect(problems).toEqual([{ record: 'customer "cus-2"', message: 'email collides with customer "cus-1"' }]);
    });

    it("reports invalid records without writing a partial plan", () => {
        const problems = problemsOf({
            customers: [
                customer({ id: " cus-1" }),
                customer({ id: "cus-2", email: "not-an-email" }),
                customer({ id: "cus-3", email: "c@example.com", deliveryCountry: "FR" }),
                customer({ id: "cus-4", email: "d@example.com", completedOrdersCount: -1 }),
                customer({
                    id: "cus-5",
                    email: "e@example.com",
                    discountCoupons: [coupon({ discountPercentage: 100 })],
                }),
                customer({
                    id: "cus-6",
                    email: "f@example.com",
                    discountCoupons: [coupon({ discountPercentage: 10.125 })],
                }),
                customer({ id: "cus-7", email: "g@example.com" }),
                customer({ id: "cus-7", email: "h@example.com" }),
            ],
            products: [
                product({ inStock: -1 }),
                product({ id: "prd-2", priceList: { gbpMinor: -1 } }),
                product({ id: "prd-3", priceList: { gbpMinor: 9.99 } }),
                product({ id: "prd-4", name: " " }),
            ],
        });

        expect(problems.map((problem) => problem.record)).toEqual([
            "customers[0]",
            'customer "cus-2"',
            "customers[2]",
            "customers[3]",
            'customer "cus-5"',
            'customer "cus-6"',
            'customer "cus-7"',
            'product "prd-1"',
            "products[1]",
            "products[2]",
            'product "prd-4"',
        ]);
    });

    it("reports coupon codes outside the ASCII policy instead of rewriting them", () => {
        const problems = problemsOf({
            customers: [
                customer({
                    discountCoupons: [
                        coupon({ code: "straße" }),
                        coupon({ code: "WEL COME" }),
                        coupon({ code: " " }),
                        coupon({ code: "X".repeat(65) }),
                        coupon({ code: "\uFB00" }),
                    ],
                }),
            ],
            products: [],
        });

        expect(problems).toEqual([
            {
                record: 'customer "cus-1"',
                message:
                    "discountCoupons[0] has a code with characters other than A–Z, a–z, 0–9, hyphen and underscore",
            },
            {
                record: 'customer "cus-1"',
                message:
                    "discountCoupons[1] has a code with characters other than A–Z, a–z, 0–9, hyphen and underscore",
            },
            { record: 'customer "cus-1"', message: "discountCoupons[2] has an empty code" },
            { record: 'customer "cus-1"', message: "discountCoupons[3] has a code longer than 64 characters" },
            {
                record: 'customer "cus-1"',
                message:
                    "discountCoupons[4] has a code with characters other than A–Z, a–z, 0–9, hyphen and underscore",
            },
        ]);
    });

    it("normalizes seed codes with the same rules as checkout", () => {
        const supplied = [" spring-sale_2026 ", "Welcome10", "a"];
        const plan = planSeed({
            customers: [customer({ discountCoupons: supplied.map((code) => coupon({ code })) })],
            products: [],
        });
        const seeded = plan.ok ? plan.value.coupons.map((entry) => entry.code).toSorted() : [];
        expect(normalizeCouponCodes(supplied)).toEqual({ ok: true, codes: seeded });
    });

    it("rejects sources that are not arrays", () => {
        expect(problemsOf({ customers: {}, products: null })).toEqual([
            { record: "customers", message: "must be an array" },
            { record: "products", message: "must be an array" },
        ]);
    });
});
