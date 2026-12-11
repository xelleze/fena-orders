import { couponRedemptions, coupons, customers, exchangeRates, products } from "@orders/db/schema";
import { applySeed, planSeed, readSeedSource, SYNTHETIC_SEED_DIRECTORY } from "@orders/db/seed";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMigratedDatabase, startApi, type ApiProcess } from "../support/api";
import { insert } from "../support/business";
import { freePort } from "../support/processes";

const AVA = "ava.thompson@example.com";
const LIAM = "liam.obrien@example.ie";
const NOAH = "noah.walsh@example.com";
const MIA = "mia.byrne@example.ie";
const REF = "reference@example.com";

type Preview = {
    customer: { name: string; deliveryCountry: string; orderCurrency: string };
    currency: string;
    deliveryCountry: string;
    vatRateBps: number;
    shippingPolicy: { feeMinor: number; freeShippingThresholdMinor: number };
    lines: {
        productId: string;
        quantity: number;
        unitPriceMinor: number;
        conversion: Record<string, unknown> | null;
        subtotalMinor: number;
        discounts: Record<string, unknown>[];
        discountMinor: number;
        netMinor: number;
        vatMinor: number;
        totalMinor: number;
    }[];
    appliedCoupons: { code: string; discountMinor: number; position: number }[];
    ignoredCoupons: { code: string; reason: string }[];
    totals: Record<string, number>;
    fingerprint: string;
};

type Item = { productId: string; quantity: number };

const today = new Date().toISOString().slice(0, 10);

describe("checkout preview and catalogue pricing API", () => {
    let fixtures: Awaited<ReturnType<typeof createMigratedDatabase>>;
    let api: ApiProcess;

    beforeAll(async () => {
        fixtures = await createMigratedDatabase("checkout");
        const { db } = fixtures.database;
        const plan = planSeed(await readSeedSource(SYNTHETIC_SEED_DIRECTORY));
        if (!plan.ok) throw new Error("synthetic seed is invalid");
        const seeded = await applySeed(db, plan.value);
        if (!seeded.ok) throw seeded.error;

        await db.insert(customers).values({
            id: "ref-cus",
            name: "Reference Customer",
            email: REF,
            deliveryCountry: "GB",
            orderCurrency: "GBP",
        });
        await db.insert(products).values([
            {
                id: "ref-a",
                name: "A",
                shortDescription: "A",
                category: null,
                inStock: 10,
                priceGbpMinor: 15_000n,
                priceEurMinor: 17_250n,
            },
            {
                id: "ref-b",
                name: "B",
                shortDescription: "B",
                category: null,
                inStock: 10,
                priceGbpMinor: 25_000n,
                priceEurMinor: 28_750n,
            },
            {
                id: "ref-tiny",
                name: "Tiny",
                shortDescription: "T",
                category: "electronics",
                inStock: 10,
                priceGbpMinor: 1n,
                priceEurMinor: 1n,
            },
            {
                id: "ref-pricey",
                name: "Pricey",
                shortDescription: "P",
                category: null,
                inStock: 10,
                priceGbpMinor: 8_333_334n,
                priceEurMinor: null,
            },
            {
                id: "ref-limit",
                name: "Limit",
                shortDescription: "L",
                category: null,
                inStock: 10,
                priceGbpMinor: 8_333_333n,
                priceEurMinor: null,
            },
        ]);
        await db.insert(coupons).values({ code: "HALF50", discountRateBps: 5_000, category: "electronics" });

        await db.transaction(async (tx) => {
            const [customer] = await tx.select().from(customers).where(eq(customers.id, "ref-cus"));
            const [loyal] = await tx.select().from(coupons).where(eq(coupons.codeNormalized, "LOYAL12"));
            if (customer === undefined || loyal === undefined) throw new Error("fixtures missing");
            const order = await insert.order(tx, customer);
            await tx
                .insert(couponRedemptions)
                .values({ customerId: customer.id, couponId: loyal.id, orderId: order.id });
        });

        api = await startApi(fixtures.connectionString);
    });

    afterAll(async () => {
        await api?.stop();
        await fixtures?.drop();
    });

    async function preview(email: string, items: Item[], couponCodes?: string[]) {
        const response = await api.post("/checkout/preview", { email, items, ...(couponCodes ? { couponCodes } : {}) });
        return {
            status: response.status,
            headers: response.headers,
            body: (await response.json()) as Preview & { code?: string; message?: string },
        };
    }

    async function listIn(currency?: string) {
        const response = await api.get(`/products?limit=100${currency ? `&currency=${currency}` : ""}`);
        const body = (await response.json()) as { items: { id: string; displayPrice: Record<string, unknown> }[] };
        return { status: response.status, byId: new Map(body.items.map((item) => [item.id, item.displayPrice])) };
    }

    async function mutableState() {
        const { db, pool } = fixtures.database;
        const counts = await pool.query(`
            SELECT (SELECT count(*) FROM orders)::int AS orders,
                   (SELECT count(*) FROM order_items)::int AS order_items,
                   (SELECT count(*) FROM coupon_redemptions)::int AS redemptions,
                   (SELECT count(*) FROM idempotency_keys)::int AS idempotency_keys,
                   (SELECT count(*) FROM notifications)::int AS notifications,
                   (SELECT count(*) FROM payment_attempts)::int AS payment_attempts`);
        return {
            counts: counts.rows,
            stock: await db
                .select({ id: products.id, inStock: products.inStock })
                .from(products)
                .orderBy(asc(products.id)),
            customers: await db.select().from(customers).orderBy(asc(customers.id)),
            coupons: await db.select().from(coupons).orderBy(asc(coupons.codeNormalized)),
        };
    }

    it("prices the reference order: £150 + £250 with a general 10% coupon", async () => {
        const { status, headers, body } = await preview(
            REF,
            [
                { productId: "ref-a", quantity: 1 },
                { productId: "ref-b", quantity: 1 },
            ],
            ["welcome10"],
        );

        expect(status).toBe(200);
        expect(headers.get("cache-control")).toBe("no-store");
        expect(body.totals).toEqual({
            subtotalMinor: 40_000,
            discountMinor: 4_000,
            discountedSubtotalMinor: 36_000,
            shippingMinor: 0,
            shippingVatMinor: 0,
            productVatMinor: 7_200,
            vatMinor: 7_200,
            totalMinor: 43_200,
        });
        expect(body.customer).toEqual({ name: "Reference Customer", deliveryCountry: "GB", orderCurrency: "GBP" });
        expect(body).toMatchObject({ currency: "GBP", deliveryCountry: "GB", vatRateBps: 2_000 });
        expect(body.appliedCoupons).toEqual([
            expect.objectContaining({
                code: "WELCOME10",
                discountRateBps: 1_000,
                category: null,
                position: 1,
                discountMinor: 4_000,
            }),
        ]);
        expect(body.lines[0]).toMatchObject({
            productId: "ref-a",
            unitPriceMinor: 15_000,
            conversion: null,
            discounts: [
                expect.objectContaining({
                    couponCode: "WELCOME10",
                    position: 1,
                    amountBeforeMinor: 15_000,
                    discountMinor: 1_500,
                    amountAfterMinor: 13_500,
                }),
            ],
            netMinor: 13_500,
            vatMinor: 2_700,
            totalMinor: 16_200,
        });
        expect(body.fingerprint).toMatch(/^v2:[0-9a-f]{64}$/u);
    });

    it("stacks seeded coupons in code order and explains every ignored code", async () => {
        const { status, body } = await preview(
            AVA,
            [{ productId: "syn-prd-001", quantity: 1 }],
            ["WELCOME10", "nope", "SUMMER25", "tech20", "FURN15"],
        );

        expect(status).toBe(200);
        expect(body.appliedCoupons.map((coupon) => [coupon.code, coupon.position, coupon.discountMinor])).toEqual([
            ["FURN15", 1, 7_485],
            ["WELCOME10", 2, 4_242],
        ]);
        expect(body.ignoredCoupons).toEqual([
            { code: "NOPE", reason: "unknown" },
            { code: "SUMMER25", reason: "expired" },
            { code: "TECH20", reason: "no_matching_products" },
        ]);
        expect(body.totals).toMatchObject({
            discountedSubtotalMinor: 38_173,
            productVatMinor: 7_635,
            shippingMinor: 0,
            totalMinor: 45_808,
        });
    });

    it("ignores a coupon the customer has already redeemed", async () => {
        const { body } = await preview(REF, [{ productId: "ref-a", quantity: 1 }], ["LOYAL12"]);
        expect(body.ignoredCoupons).toEqual([{ code: "LOYAL12", reason: "already_redeemed" }]);
        expect(body.appliedCoupons).toEqual([]);
    });

    it("converts a GBP-only product for an IE/EUR customer and records the conversion", async () => {
        const { status, body } = await preview(LIAM, [{ productId: "syn-prd-003", quantity: 2 }]);

        expect(status).toBe(200);
        expect(body).toMatchObject({ currency: "EUR", deliveryCountry: "IE", vatRateBps: 2_300 });
        expect(body.lines[0]).toMatchObject({
            unitPriceMinor: 29_785,
            conversion: {
                sourceCurrency: "GBP",
                sourceUnitPriceMinor: 25_900,
                exchangeRate: "1.15",
                direction: "GBP_TO_EUR",
                provider: "simulated",
                observedOn: today,
            },
            subtotalMinor: 59_570,
        });
        expect(body.totals).toMatchObject({ productVatMinor: 13_701, shippingMinor: 0, totalMinor: 73_271 });

        const rows = await fixtures.database.db.select().from(exchangeRates);
        expect(rows).toEqual([
            expect.objectContaining({ provider: "simulated", rate: "1.15", baseCurrency: "GBP", quoteCurrency: "EUR" }),
        ]);
    });

    it("converts a EUR-only product for an IE/GBP customer with the same canonical rate", async () => {
        const { body } = await preview(MIA, [{ productId: "syn-prd-004", quantity: 1 }]);
        expect(body.lines[0]).toMatchObject({
            unitPriceMinor: 26_000,
            conversion: expect.objectContaining({ direction: "EUR_TO_GBP", exchangeRate: "1.15" }),
        });
        expect(body.totals).toMatchObject({ productVatMinor: 5_980, shippingMinor: 0, totalMinor: 31_980 });
    });

    it("charges GB/EUR shipping with VAT below the threshold, matching the email case-insensitively", async () => {
        const { status, body } = await preview(NOAH.toUpperCase(), [{ productId: "syn-prd-007", quantity: 1 }]);
        expect(status).toBe(200);
        expect(body.totals).toEqual({
            subtotalMinor: 349,
            discountMinor: 0,
            discountedSubtotalMinor: 349,
            shippingMinor: 599,
            shippingVatMinor: 120,
            productVatMinor: 70,
            vatMinor: 190,
            totalMinor: 1_138,
        });
    });

    it("keeps a zero-priced product valid and ignores a coupon that discounts nothing", async () => {
        const { status, body } = await preview(AVA, [{ productId: "syn-prd-005", quantity: 3 }], ["TECH20"]);
        expect(status).toBe(200);
        expect(body.lines[0]).toMatchObject({ unitPriceMinor: 0, subtotalMinor: 0, netMinor: 0, vatMinor: 0 });
        expect(body.lines[0]?.discounts).toEqual([]);
        expect(body.appliedCoupons).toEqual([]);
        expect(body.ignoredCoupons).toEqual([{ code: "TECH20", reason: "no_monetary_benefit" }]);
        expect(body.totals).toMatchObject({ shippingMinor: 499, shippingVatMinor: 100, totalMinor: 599 });
    });

    it("allows overselling only where the product permits it", async () => {
        expect((await preview(AVA, [{ productId: "syn-prd-006", quantity: 3 }])).status).toBe(200);
        expect((await preview(AVA, [{ productId: "syn-prd-001", quantity: 5 }])).status).toBe(200);
    });

    it("accepts a payable total of exactly 10,000,000 minor units", async () => {
        const { status, body } = await preview(REF, [{ productId: "ref-limit", quantity: 1 }]);
        expect(status).toBe(200);
        expect(body.totals.totalMinor).toBe(10_000_000);
    });

    it.each([
        ["an invalid email", "not-an-email", [{ productId: "ref-a", quantity: 1 }], undefined, 422, "VALIDATION"],
        [
            "an unknown customer",
            "nobody@example.com",
            [{ productId: "ref-a", quantity: 1 }],
            undefined,
            404,
            "NOT_FOUND",
        ],
        ["an empty order", AVA, [], undefined, 422, "VALIDATION"],
        ["a zero quantity", AVA, [{ productId: "ref-a", quantity: 0 }], undefined, 422, "VALIDATION"],
        ["a fractional quantity", AVA, [{ productId: "ref-a", quantity: 1.5 }], undefined, 422, "VALIDATION"],
        [
            "101 units split across lines",
            AVA,
            [
                { productId: "ref-a", quantity: 60 },
                { productId: "ref-a", quantity: 41 },
            ],
            undefined,
            422,
            "VALIDATION",
        ],
        [
            "six coupon codes",
            AVA,
            [{ productId: "ref-a", quantity: 1 }],
            ["A", "B", "C", "D", "E", "F"],
            422,
            "VALIDATION",
        ],
        ["a 65-character coupon code", AVA, [{ productId: "ref-a", quantity: 1 }], ["X".repeat(65)], 422, "VALIDATION"],
        ["a non-ASCII coupon code", AVA, [{ productId: "ref-a", quantity: 1 }], ["straße"], 422, "VALIDATION"],
        [
            "a ligature that upper-cases to ASCII",
            AVA,
            [{ productId: "ref-a", quantity: 1 }],
            ["\uFB00"],
            422,
            "VALIDATION",
        ],
        ["a coupon code with a space", AVA, [{ productId: "ref-a", quantity: 1 }], ["WEL COME10"], 422, "VALIDATION"],
        [
            "an unknown product",
            AVA,
            [{ productId: "does-not-exist", quantity: 1 }],
            undefined,
            422,
            "PRODUCT_NOT_FOUND",
        ],
        [
            "an out-of-stock product",
            AVA,
            [{ productId: "syn-prd-002", quantity: 1 }],
            undefined,
            422,
            "INSUFFICIENT_STOCK",
        ],
        [
            "more units than stock",
            AVA,
            [{ productId: "syn-prd-001", quantity: 6 }],
            undefined,
            422,
            "INSUFFICIENT_STOCK",
        ],
        [
            "a product with no price",
            AVA,
            [{ productId: "syn-prd-008", quantity: 1 }],
            undefined,
            422,
            "PRICE_UNAVAILABLE",
        ],
        [
            "coupons making a paid line free",
            AVA,
            [{ productId: "ref-tiny", quantity: 1 }],
            ["HALF50"],
            422,
            "COUPON_COMBINATION_REJECTED",
        ],
        [
            "a total over the order limit",
            REF,
            [{ productId: "ref-pricey", quantity: 1 }],
            undefined,
            422,
            "ORDER_LIMIT_EXCEEDED",
        ],
    ])("rejects %s", async (_, email, items, codes, status, code) => {
        const response = await preview(email, items, codes);
        expect(response.status).toBe(status);
        expect(response.body.code).toBe(code);
        expect(JSON.stringify(response.body)).not.toContain(email);
    });

    it.each([
        ["an unknown body field", { email: AVA, items: [{ productId: "ref-a", quantity: 1 }], total: 1 }],
        ["a client-supplied price", { email: AVA, items: [{ productId: "ref-a", quantity: 1, unitPriceMinor: 1 }] }],
        ["a string quantity", { email: AVA, items: [{ productId: "ref-a", quantity: "1" }] }],
        ["missing items", { email: AVA }],
        ["a non-string coupon", { email: AVA, items: [{ productId: "ref-a", quantity: 1 }], couponCodes: [10] }],
    ])("rejects %s at the boundary", async (_, body) => {
        const response = await api.post("/checkout/preview", body);
        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({ code: "VALIDATION" });
    });

    it("explains the coupon code alphabet", async () => {
        const response = await preview(AVA, [{ productId: "ref-a", quantity: 1 }], ["WELCOME10", "welcome\u0131"]);
        expect(response.body).toEqual({
            code: "VALIDATION",
            message: "Coupon codes may contain only the letters A–Z, digits, hyphens and underscores.",
        });
    });

    it("rejects a body that is not JSON", async () => {
        const response = await api.post("/checkout/preview", "{");
        expect(response.status).toBe(422);
        expect(await response.json()).toEqual({ code: "VALIDATION", message: "The request body is not valid JSON." });
    });

    it("returns the same fingerprint for equivalent requests and a new one when the order changes", async () => {
        const items = [
            { productId: "syn-prd-001", quantity: 1 },
            { productId: "syn-prd-007", quantity: 2 },
        ];
        const first = await preview(AVA, items, ["WELCOME10", "FURN15"]);
        const again = await preview(AVA, items, ["WELCOME10", "FURN15"]);
        const reordered = await preview(
            ` ${AVA.toUpperCase()} `,
            [
                { productId: "syn-prd-007", quantity: 1 },
                { productId: "syn-prd-001", quantity: 1 },
                { productId: "syn-prd-007", quantity: 1 },
            ],
            ["furn15", " welcome10 ", "FURN15"],
        );
        const changed = await preview(
            AVA,
            [
                { productId: "syn-prd-001", quantity: 1 },
                { productId: "syn-prd-007", quantity: 3 },
            ],
            ["WELCOME10", "FURN15"],
        );

        expect(again.body.fingerprint).toBe(first.body.fingerprint);
        expect(reordered.body.fingerprint).toBe(first.body.fingerprint);
        expect(changed.body.fingerprint).not.toBe(first.body.fingerprint);
    });

    it("never creates orders, reserves stock, consumes coupons or records notifications", async () => {
        const before = await mutableState();
        await preview(AVA, [{ productId: "syn-prd-001", quantity: 5 }], ["WELCOME10", "FURN15"]);
        await preview(LIAM, [{ productId: "syn-prd-003", quantity: 4 }], ["WELCOME10"]);
        await preview(REF, [{ productId: "ref-a", quantity: 1 }], ["LOYAL12"]);
        await preview(AVA, [{ productId: "syn-prd-002", quantity: 1 }]);
        expect(await mutableState()).toEqual(before);
    });

    it("keeps emails and request bodies out of the logs", () => {
        const logs = JSON.stringify(api.service.logs);
        for (const email of [AVA, LIAM, MIA, REF]) expect(logs).not.toContain(email);
        expect(logs).not.toContain("ref-pricey");
    });

    describe("catalogue display currency", () => {
        it("defaults to GBP and converts EUR-only prices", async () => {
            const { status, byId } = await listIn();
            expect(status).toBe(200);
            expect(byId.get("syn-prd-001")).toEqual({
                status: "available",
                currency: "GBP",
                unitPriceMinor: 49_900,
                conversion: null,
            });
            expect(byId.get("syn-prd-004")).toEqual({
                status: "available",
                currency: "GBP",
                unitPriceMinor: 26_000,
                conversion: {
                    sourceCurrency: "EUR",
                    sourceUnitPriceMinor: 29_900,
                    exchangeRate: "1.15",
                    direction: "EUR_TO_GBP",
                    provider: "simulated",
                    observedOn: today,
                },
            });
            expect(byId.get("syn-prd-005")).toMatchObject({ status: "available", unitPriceMinor: 0, conversion: null });
            expect(byId.get("syn-prd-008")).toEqual({ status: "unavailable", currency: "GBP", reason: "no_price" });
        });

        it("shows prices in EUR on request, in the listing and the detail view alike", async () => {
            const { byId } = await listIn("EUR");
            expect(byId.get("syn-prd-003")).toMatchObject({
                status: "available",
                currency: "EUR",
                unitPriceMinor: 29_785,
            });
            expect(byId.get("syn-prd-004")).toMatchObject({
                currency: "EUR",
                unitPriceMinor: 29_900,
                conversion: null,
            });

            const detail = await api.get("/products/syn-prd-003?currency=EUR");
            expect(((await detail.json()) as { displayPrice: unknown }).displayPrice).toEqual(byId.get("syn-prd-003"));
        });

        it("matches the checkout's resolved unit price", async () => {
            const { byId } = await listIn("EUR");
            const { body } = await preview(LIAM, [{ productId: "syn-prd-003", quantity: 1 }]);
            expect(body.lines[0]?.unitPriceMinor).toBe(byId.get("syn-prd-003")?.unitPriceMinor);
        });

        it.each(["USD", "gbp", ""])("rejects the display currency %j", async (currency) => {
            const response = await api.get(`/products?currency=${currency}`);
            expect(response.status).toBe(422);
        });
    });

    describe("with live FX selected and the provider unreachable", () => {
        let live: ApiProcess;

        beforeAll(async () => {
            const closedPort = await freePort();
            live = await startApi(fixtures.connectionString, {
                FX_PROVIDER: "frankfurter",
                FRANKFURTER_BASE_URL: `http://127.0.0.1:${closedPort}`,
            });
        });

        afterAll(async () => {
            await live?.stop();
        });

        it("still prices explicit-currency orders without touching the network", async () => {
            const before = live.service.logs.length;
            const response = await live.post("/checkout/preview", {
                email: AVA,
                items: [{ productId: "syn-prd-001", quantity: 1 }],
            });
            expect(response.status).toBe(200);
            expect(live.service.logs.slice(before).map((line) => line.msg)).not.toContain("fx cache miss");
        });

        it("refuses conversion with a typed 503 and never falls back to the simulated rate", async () => {
            const response = await live.post("/checkout/preview", {
                email: LIAM,
                items: [{ productId: "syn-prd-003", quantity: 1 }],
            });
            expect(response.status).toBe(503);
            expect(await response.json()).toEqual({
                code: "FX_UNAVAILABLE",
                message: "Currency conversion is temporarily unavailable. Try again shortly.",
            });
            expect(live.service.logs).toContainEqual(
                expect.objectContaining({ msg: "fx refresh failed", reason: "network", provider: "frankfurter" }),
            );
        });

        it("keeps serving the catalogue, marking only converted prices unavailable", async () => {
            const response = await live.get("/products?limit=100&currency=EUR");
            expect(response.status).toBe(200);
            const body = (await response.json()) as { items: { id: string; displayPrice: unknown }[] };
            const byId = new Map(body.items.map((item) => [item.id, item.displayPrice]));
            expect(byId.get("syn-prd-003")).toEqual({
                status: "unavailable",
                currency: "EUR",
                reason: "fx_unavailable",
            });
            expect(byId.get("syn-prd-001")).toMatchObject({ status: "available", unitPriceMinor: 57_900 });
        });
    });
});
