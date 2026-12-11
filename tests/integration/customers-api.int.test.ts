import { couponRedemptions, coupons, customers } from "@orders/db/schema";
import { asc, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMigratedDatabase, startApi, type ApiProcess } from "../support/api";

const LONGEST_LOCAL_PART = "a".repeat(254 - "@example.com".length);

const CUSTOMERS = [
    {
        id: "id-gb-gbp",
        name: "Ava Thompson",
        email: "Ava.Thompson@Example.com",
        deliveryCountry: "GB",
        orderCurrency: "GBP",
        completedOrdersCount: 7,
        abandonedOrdersCount: 2,
    },
    { id: "id-gb-eur", name: "Noah Walsh", email: "noah@example.com", deliveryCountry: "GB", orderCurrency: "EUR" },
    { id: "id-ie-eur", name: "Aoife Byrne", email: "aoife@example.ie", deliveryCountry: "IE", orderCurrency: "EUR" },
    { id: "id-ie-gbp", name: "Cian Murphy", email: "cian@example.ie", deliveryCountry: "IE", orderCurrency: "GBP" },
    {
        id: "id-longest",
        name: "Longest Address",
        email: `${LONGEST_LOCAL_PART}@example.com`,
        deliveryCountry: "GB",
        orderCurrency: "GBP",
    },
] as const;

const IDENTITY_KEYS = ["deliveryCountry", "name", "orderCurrency"];

describe("customer identification API", () => {
    let fixtures: Awaited<ReturnType<typeof createMigratedDatabase>>;
    let api: ApiProcess;

    beforeAll(async () => {
        fixtures = await createMigratedDatabase("customers");
        const db = fixtures.database.db;
        await db.insert(customers).values([...CUSTOMERS]);
        const [coupon] = await db.insert(coupons).values({ code: "WELCOME10", discountRateBps: 1_000 }).returning();
        if (coupon === undefined) throw new Error("coupon fixture missing");
        api = await startApi(fixtures.connectionString);
    });

    afterAll(async () => {
        await api?.stop();
        await fixtures?.drop();
    });

    const identify = (body: unknown) => api.post("/customers/identify", body);

    function customerRows() {
        return fixtures.database.db.select().from(customers).orderBy(asc(customers.id));
    }

    it.each(CUSTOMERS.map((customer) => [customer.deliveryCountry, customer.orderCurrency, customer] as const))(
        "identifies a %s/%s customer with exactly their name, country and currency",
        async (_country, _currency, customer) => {
            const response = await identify({ email: customer.email });

            expect(response.status).toBe(200);
            const body = (await response.json()) as Record<string, unknown>;
            expect(body).toEqual({
                name: customer.name,
                deliveryCountry: customer.deliveryCountry,
                orderCurrency: customer.orderCurrency,
            });
            expect(Object.keys(body).toSorted()).toEqual(IDENTITY_KEYS);
            expect(response.headers.get("cache-control")).toBe("no-store");
        },
    );

    it.each([
        ["different case", "AVA.THOMPSON@EXAMPLE.COM"],
        ["surrounding whitespace", "  ava.thompson@example.com \t"],
        ["both", " \nAva.THOMPSON@example.COM  "],
    ])("matches an email with %s", async (_label, email) => {
        const response = await identify({ email });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ name: "Ava Thompson", deliveryCountry: "GB", orderCurrency: "GBP" });
    });

    it("reports an unknown email as not found, without caching", async () => {
        const response = await identify({ email: "nobody@example.com" });

        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ code: "NOT_FOUND", message: "Record not found" });
        expect(response.headers.get("cache-control")).toBe("no-store");
    });

    it.each(["", "   ", "plainaddress", "@example.com", "ava@", "ava@example", "two words@example.com", "a@b@c.com"])(
        "rejects the malformed email %j",
        async (email) => {
            const response = await identify({ email });
            const text = await response.text();

            expect(response.status).toBe(422);
            expect(JSON.parse(text)).toEqual({
                code: "VALIDATION",
                message: "Enter a valid email address of at most 254 characters.",
            });
            if (email.trim() !== "") expect(text).not.toContain(email);
        },
    );

    it("accepts a 254-character email and rejects a 255-character one", async () => {
        const longest = await identify({ email: CUSTOMERS[4].email });
        const tooLong = await identify({ email: `a${CUSTOMERS[4].email}` });

        expect(CUSTOMERS[4].email).toHaveLength(254);
        expect(longest.status).toBe(200);
        expect(tooLong.status).toBe(422);
        expect(await tooLong.json()).toMatchObject({ code: "VALIDATION" });
    });

    it.each([
        ["a missing email", {}, "Invalid value for email."],
        ["a non-string email", { email: 42 }, "Invalid value for email."],
        ["an unexpected field", { email: "ava.thompson@example.com", password: "x" }, "Invalid value for password."],
        ["an array body", ["ava.thompson@example.com"], expect.stringMatching(/^Invalid value for /u)],
    ])("rejects %s with a typed validation error that does not echo the input", async (_label, body, message) => {
        const response = await identify(body);
        const text = await response.text();

        expect(response.status).toBe(422);
        expect(JSON.parse(text)).toEqual({ code: "VALIDATION", message });
        expect(text).not.toContain("ava.thompson");
    });

    it("rejects a body that is not JSON without echoing it", async () => {
        const response = await identify('{"email":"ava.thompson@example.com"');
        const text = await response.text();

        expect(response.status).toBe(422);
        expect(JSON.parse(text)).toEqual({ code: "VALIDATION", message: "The request body is not valid JSON." });
        expect(text).not.toContain("ava.thompson");
    });

    it("does not modify customers, record redemptions or create sessions", async () => {
        const before = await customerRows();

        const responses = await Promise.all([
            identify({ email: "ava.thompson@example.com" }),
            identify({ email: "nobody@example.com" }),
            identify({ email: "not an email" }),
        ]);

        for (const response of responses) {
            expect(response.headers.get("set-cookie")).toBeNull();
            expect(response.headers.get("authorization")).toBeNull();
        }
        expect(await customerRows()).toEqual(before);
        const [redemptions] = await fixtures.database.db
            .select({ count: sql<number>`count(*)::int` })
            .from(couponRedemptions);
        expect(redemptions?.count).toBe(0);
    });

    it("never writes customer email addresses to the API logs", () => {
        const logged = JSON.stringify(api.service.logs) + api.service.stderr.join("");

        for (const customer of CUSTOMERS) expect(logged.toLowerCase()).not.toContain(customer.email.toLowerCase());
        expect(logged).not.toContain("nobody@example.com");
    });
});
