import type { Database } from "@orders/db";
import { products } from "@orders/db/schema";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMigratedDatabase, startApi, type ApiProcess } from "../support/api";

type ProductInsert = typeof products.$inferInsert;

type PublicProduct = {
    id: string;
    name: string;
    shortDescription: string;
    category: "furniture" | "electronics" | null;
    availableQuantity: number;
    allowSellingWhenOutOfStock: boolean;
    priceList: { gbpMinor: number | null; eurMinor: number | null };
    displayPrice: unknown;
};

type Page = { items: PublicProduct[]; nextCursor: string | null };

function product(id: string, overrides: Partial<ProductInsert> = {}): ProductInsert {
    return {
        id,
        name: `Product ${id}`,
        shortDescription: `Description of ${id}`,
        category: "furniture",
        inStock: 3,
        allowSellingWhenOutOfStock: false,
        priceGbpMinor: 1_000n,
        priceEurMinor: 1_200n,
        ...overrides,
    };
}

const NON_UUID_ID = "SKU 42:béta/₂";
const PERCENT_ID = "literal%2Fpercent";

const FIXTURES = [
    product("cat-both", { priceGbpMinor: 49_900n, priceEurMinor: 57_900n, inStock: 5 }),
    product("cat-gbp-only", { category: "electronics", priceGbpMinor: 12_999n, priceEurMinor: null }),
    product("cat-eur-only", { priceGbpMinor: null, priceEurMinor: 8_500n }),
    product("cat-no-price", { category: null, priceGbpMinor: null, priceEurMinor: null }),
    product("cat-zero-price", { category: "electronics", priceGbpMinor: 0n, priceEurMinor: null }),
    product("cat-oversold", { inStock: -4, allowSellingWhenOutOfStock: true }),
    product("cat-out-of-stock", { category: "electronics", inStock: 0 }),
    product("cat-uncategorized", { category: null }),
    product(NON_UUID_ID, { category: null }),
    product(PERCENT_ID, { category: "electronics" }),
    ...Array.from({ length: 130 }, (_, index) =>
        product(`bulk-${String(index).padStart(3, "0")}`, { category: index % 2 === 0 ? "furniture" : "electronics" }),
    ),
];

const FIXTURE_COUNT = FIXTURES.length;

describe("product catalogue API", () => {
    let fixtures: Awaited<ReturnType<typeof createMigratedDatabase>>;
    let database: Database;
    let api: ApiProcess;

    beforeAll(async () => {
        fixtures = await createMigratedDatabase("catalog");
        database = fixtures.database;
        api = await startApi(fixtures.connectionString);
    });

    afterAll(async () => {
        await api?.stop();
        await fixtures?.drop();
    });

    async function list(query = ""): Promise<{ status: number; body: Page }> {
        const response = await api.get(`/products${query}`);
        return { status: response.status, body: (await response.json()) as Page };
    }

    async function listAll(query: Record<string, string> = {}) {
        const ids: string[] = [];
        const pages: Page[] = [];
        let cursor: string | null = null;
        do {
            const params = new URLSearchParams({ ...query, ...(cursor === null ? {} : { cursor }) });
            const { status, body } = await list(`?${params}`);
            expect(status).toBe(200);
            pages.push(body);
            ids.push(...body.items.map((item) => item.id));
            cursor = body.nextCursor;
        } while (cursor !== null);
        return { ids, pages };
    }

    async function storedIds() {
        const rows = await database.db.select({ id: products.id }).from(products).orderBy(asc(products.id));
        return rows.map((row) => row.id);
    }

    it("returns an empty page when the catalogue is empty", async () => {
        const { status, body } = await list();

        expect(status).toBe(200);
        expect(body).toEqual({ items: [], nextCursor: null });
    });

    describe("with products", () => {
        beforeAll(async () => {
            await database.db.insert(products).values(FIXTURES);
        });

        it("serves anonymous browsing without credentials, sessions or cookies", async () => {
            const response = await api.get("/products");

            expect(response.status).toBe(200);
            expect(response.headers.get("set-cookie")).toBeNull();
            expect(response.headers.get("x-trace-id")).toMatch(/^[0-9a-f]{32}$/u);
        });

        it("uses a page size of 20 by default and allows up to 100", async () => {
            const byDefault = await list();
            const maximum = await list("?limit=100");

            expect(byDefault.body.items).toHaveLength(20);
            expect(byDefault.body.nextCursor).not.toBeNull();
            expect(maximum.body.items).toHaveLength(100);
            expect(maximum.body.nextCursor).not.toBeNull();
        });

        it("pages through every product exactly once, in stable id order", async () => {
            const expected = await storedIds();
            const first = await listAll({ limit: "7" });
            const second = await listAll({ limit: "7" });

            expect(first.ids).toEqual(expected);
            expect(new Set(first.ids).size).toBe(FIXTURE_COUNT);
            expect(second.pages).toEqual(first.pages);
            expect(first.pages.at(-1)?.nextCursor).toBeNull();
            expect(first.pages.slice(0, -1).every((page) => page.items.length === 7)).toBe(true);
        });

        it("returns no next cursor when the last page is exactly full", async () => {
            const uncategorized = FIXTURES.filter((p) => p.category === null).length;
            const { body } = await list(`?category=uncategorized&limit=${uncategorized}`);

            expect(body.items).toHaveLength(uncategorized);
            expect(body.nextCursor).toBeNull();
        });

        it.each([
            ["furniture", (p: ProductInsert) => p.category === "furniture"],
            ["electronics", (p: ProductInsert) => p.category === "electronics"],
            ["uncategorized", (p: ProductInsert) => p.category === null],
        ] as const)("filters by the %s category", async (category, matches) => {
            const { ids } = await listAll({ category, limit: "30" });

            const expected = FIXTURES.filter((p) => matches(p)).map((p) => p.id);
            expect(new Set(ids)).toEqual(new Set(expected));
            expect(ids).toHaveLength(expected.length);
        });

        it("returns every category when the filter is omitted", async () => {
            const { ids } = await listAll({ limit: "100" });

            expect(new Set(ids)).toEqual(new Set(FIXTURES.map((p) => p.id)));
        });

        it("represents prices, availability and selling permission without altering stock", async () => {
            const { ids, pages } = await listAll({ limit: "100" });
            const byId = new Map(pages.flatMap((page) => page.items).map((item) => [item.id, item]));
            expect(ids).toContain("cat-both");

            expect(byId.get("cat-both")).toEqual({
                id: "cat-both",
                name: "Product cat-both",
                shortDescription: "Description of cat-both",
                category: "furniture",
                availableQuantity: 5,
                allowSellingWhenOutOfStock: false,
                priceList: { gbpMinor: 49_900, eurMinor: 57_900 },
                displayPrice: { status: "available", currency: "GBP", unitPriceMinor: 49_900, conversion: null },
            });
            expect(byId.get("cat-gbp-only")?.priceList).toEqual({ gbpMinor: 12_999, eurMinor: null });
            expect(byId.get("cat-eur-only")?.priceList).toEqual({ gbpMinor: null, eurMinor: 8_500 });
            expect(byId.get("cat-no-price")?.priceList).toEqual({ gbpMinor: null, eurMinor: null });
            expect(byId.get("cat-zero-price")?.priceList).toEqual({ gbpMinor: 0, eurMinor: null });
            expect(byId.get("cat-oversold")).toMatchObject({ availableQuantity: 0, allowSellingWhenOutOfStock: true });
            expect(byId.get("cat-out-of-stock")).toMatchObject({
                availableQuantity: 0,
                allowSellingWhenOutOfStock: false,
            });

            const [stored] = await database.db
                .select({ inStock: products.inStock })
                .from(products)
                .where(eq(products.id, "cat-oversold"));
            expect(stored?.inStock).toBe(-4);
        });

        it("returns the same representation from the detail endpoint as from the listing", async () => {
            const { pages } = await listAll({ limit: "100" });

            for (const item of pages.flatMap((page) => page.items)) {
                const response = await api.get(`/products/${encodeURIComponent(item.id)}`);
                expect(response.status, item.id).toBe(200);
                expect(await response.json()).toEqual(item);
            }
        });

        it.each([NON_UUID_ID, PERCENT_ID])("accepts the supplied, non-UUID product id %j", async (id) => {
            const response = await api.get(`/products/${encodeURIComponent(id)}`);

            expect(response.status).toBe(200);
            expect(await response.json()).toMatchObject({ id });
        });

        it("rejects a product id that is not correctly URL-encoded", async () => {
            const response = await api.get("/products/broken%E0%A4");

            expect(response.status).toBe(422);
            expect(await response.json()).toEqual({
                code: "VALIDATION",
                message: "The product id is not correctly URL-encoded.",
            });
        });

        it("reports a missing product as not found", async () => {
            const response = await api.get("/products/does-not-exist");

            expect(response.status).toBe(404);
            expect(await response.json()).toEqual({ code: "NOT_FOUND", message: "Record not found" });
        });

        it.each([
            ["limit=0", "limit"],
            ["limit=101", "limit"],
            ["limit=-1", "limit"],
            ["limit=1.5", "limit"],
            ["limit=ten", "limit"],
            ["limit=", "limit"],
            ["category=toys", "category"],
            ["category=", "category"],
            ["unexpected=1", "unexpected"],
        ])("rejects the invalid query %s with a typed validation error", async (query, field) => {
            const response = await api.get(`/products?${query}`);

            expect(response.status).toBe(422);
            expect(await response.json()).toEqual({ code: "VALIDATION", message: `Invalid value for ${field}.` });
        });

        it.each([
            ["not base64", "%%%"],
            ["padded base64", "Y2F0LWJvdGg="],
            ["non-canonical base64", "Y2F0LWJvdGh"],
            ["invalid UTF-8", "_w"],
            ["blank id", "IA"],
            ["empty", ""],
            ["oversized", "A".repeat(1_100)],
        ])("rejects a malformed cursor (%s)", async (_label, cursor) => {
            const response = await api.get(`/products?cursor=${cursor}`);

            expect(response.status).toBe(422);
            expect(await response.json()).toEqual({ code: "VALIDATION", message: "The pagination cursor is invalid." });
        });

        it("rejects a blank product id", async () => {
            const response = await api.get("/products/%20");

            expect(response.status).toBe(422);
            expect(await response.json()).toEqual({ code: "VALIDATION", message: "The product id must not be blank." });
        });

        it("serializes the largest exact amount and refuses amounts JSON cannot represent exactly", async () => {
            await database.db
                .insert(products)
                .values([
                    product("zz-max-safe", { priceGbpMinor: BigInt(Number.MAX_SAFE_INTEGER), priceEurMinor: null }),
                    product("zz-unsafe", { priceGbpMinor: BigInt(Number.MAX_SAFE_INTEGER) + 1n, priceEurMinor: null }),
                ]);
            try {
                const safe = await api.get("/products/zz-max-safe");
                expect(await safe.json()).toMatchObject({ priceList: { gbpMinor: Number.MAX_SAFE_INTEGER } });

                const afterMaxSafe = Buffer.from("zz-max-safe").toString("base64url");
                for (const path of ["/products/zz-unsafe", `/products?cursor=${afterMaxSafe}`]) {
                    const response = await api.get(path);
                    expect(response.status, path).toBe(500);
                    expect(await response.json()).toEqual({ code: "INTERNAL", message: "Something went wrong." });
                }
                expect(api.service.logs).toContainEqual(
                    expect.objectContaining({
                        msg: "request failed",
                        err: expect.objectContaining({ type: "UnsafeMinorUnitsError" }),
                    }),
                );
            } finally {
                await database.db.delete(products).where(eq(products.id, "zz-max-safe"));
                await database.db.delete(products).where(eq(products.id, "zz-unsafe"));
            }
        });

        it("hides database failures behind a generic internal error", async () => {
            await database.pool.query("ALTER TABLE products RENAME TO products_unavailable");
            try {
                for (const path of ["/products", "/products/cat-both"]) {
                    const response = await api.get(path);
                    const text = await response.text();

                    expect(response.status, path).toBe(500);
                    expect(JSON.parse(text)).toEqual({ code: "INTERNAL", message: "Something went wrong." });
                    expect(text).not.toMatch(/products|relation|select|postgres/iu);
                    expect(response.headers.get("x-trace-id")).toMatch(/^[0-9a-f]{32}$/u);
                }
            } finally {
                await database.pool.query("ALTER TABLE products_unavailable RENAME TO products");
            }
        });
    });
});

describe("product catalogue API without a database", () => {
    it("reports an unreachable database as a temporary failure", async () => {
        const api = await startApi("postgres://dev:dev@127.0.0.1:1/orders_unreachable_test");
        try {
            for (const path of ["/products", "/products/cat-both"]) {
                const response = await api.get(path);
                expect(response.status, path).toBe(503);
                expect(await response.json()).toEqual({
                    code: "SERVICE_UNAVAILABLE",
                    message: "The service is temporarily unavailable. Try again shortly.",
                });
            }
        } finally {
            await api.stop();
        }
    });
});
