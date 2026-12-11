import { randomUUID } from "node:crypto";
import { expireDueOrders } from "@orders/db/queries/orders";
import { coupons, customers, products } from "@orders/db/schema";
import { createQueueClient, overdueOrdersSweepQueue, toJobData, type QueueClient } from "@orders/queue";
import { createLogger } from "@orders/telemetry";
import { startWorker, type Worker } from "@orders/worker";
import { createHandlers } from "@orders/worker/handlers";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMigratedDatabase, startApi, type ApiProcess } from "../support/api";
import { waitFor } from "../support/wait";

type Item = { productId: string; quantity: number };
type Attempt = { id: string; status: string; failureCode: string | null };
type Order = {
    id: string;
    status: string;
    createdAt: string;
    expiresAt: string;
    paidAt: string | null;
    lines: { productId: string; quantity: number; discounts: { couponCode: string }[] }[];
    totals: Record<string, number>;
    paymentAttempts: Attempt[];
};
type Body = Order & { code?: string; message?: string; fingerprint?: string; totals: Record<string, number> };

describe("orders and payments API", () => {
    let fixtures: Awaited<ReturnType<typeof createMigratedDatabase>>;
    let api: ApiProcess;
    let sequence = 0;

    beforeAll(async () => {
        fixtures = await createMigratedDatabase("orders");
        await fixtures.database.db.insert(coupons).values([
            { code: "SAVE10", discountRateBps: 1_000, category: null },
            { code: "TECH20", discountRateBps: 2_000, category: "electronics" },
        ]);
        api = await startApi(fixtures.connectionString, { DATABASE_POOL_MAX: "10" });
    });

    afterAll(async () => {
        await api?.stop();
        await fixtures?.drop();
    });

    async function newCustomer(overrides: Partial<typeof customers.$inferInsert> = {}) {
        sequence += 1;
        const [customer] = await fixtures.database.db
            .insert(customers)
            .values({
                id: `cus-${sequence}`,
                name: `Customer ${sequence}`,
                email: `customer${sequence}@example.com`,
                deliveryCountry: "GB",
                orderCurrency: "GBP",
                completedOrdersCount: 3,
                abandonedOrdersCount: 1,
                ...overrides,
            })
            .returning();
        if (customer === undefined) throw new Error("customer not created");
        return customer;
    }

    async function newProduct(overrides: Partial<typeof products.$inferInsert> = {}) {
        sequence += 1;
        const [product] = await fixtures.database.db
            .insert(products)
            .values({
                id: `prd-${sequence}`,
                name: `Product ${sequence}`,
                shortDescription: "A product",
                category: "furniture",
                inStock: 10,
                priceGbpMinor: 2_000n,
                priceEurMinor: 2_300n,
                ...overrides,
            })
            .returning();
        if (product === undefined) throw new Error("product not created");
        return product;
    }

    async function send(path: string, body: unknown, key: string | null = randomUUID()) {
        const response = await api.post(path, body, {
            headers: {
                "content-type": "application/json",
                ...(key === null ? {} : { "idempotency-key": key }),
            },
        });
        return { status: response.status, headers: response.headers, body: (await response.json()) as Body };
    }

    async function orderRequest(email: string, items: Item[], couponCodes: string[] = []) {
        const preview = await api.post("/checkout/preview", { email, items, couponCodes });
        const { fingerprint } = (await preview.json()) as { fingerprint: string };
        return { email, items, couponCodes, fingerprint };
    }

    async function placeOrder(email: string, items: Item[], couponCodes: string[] = []) {
        const created = await send("/orders", await orderRequest(email, items, couponCodes));
        expect(created.status, JSON.stringify(created.body)).toBe(201);
        return created.body;
    }

    const pay = (orderId: string, simulate?: "success" | "decline", key?: string) =>
        send(`/orders/${orderId}/payments`, simulate === undefined ? {} : { simulate }, key);

    async function getOrder(orderId: string) {
        const response = await api.get(`/orders/${orderId}`);
        return { status: response.status, body: (await response.json()) as Body };
    }

    async function stockOf(productId: string) {
        const [row] = await fixtures.database.db
            .select({ inStock: products.inStock })
            .from(products)
            .where(eq(products.id, productId));
        return row?.inStock;
    }

    async function statsOf(customerId: string) {
        const [row] = await fixtures.database.db
            .select({ completed: customers.completedOrdersCount, abandoned: customers.abandonedOrdersCount })
            .from(customers)
            .where(eq(customers.id, customerId));
        return row;
    }

    async function count(query: string, ...values: unknown[]) {
        const result = await fixtures.database.pool.query<{ count: number }>(query, values);
        return result.rows[0]?.count;
    }

    /**
     * Holds a row lock until `waiters` other sessions are blocked behind locks, then releases it, so
     * the requests in `run` are genuinely concurrent at the decisive point.
     */
    async function whileLocked<T>(lockSql: string, values: unknown[], waiters: number, run: () => Promise<T>) {
        const client = await fixtures.database.pool.connect();
        try {
            await client.query("BEGIN");
            await client.query(lockSql, values);
            const pending = run();
            await waitFor(
                async () =>
                    ((await count(
                        `SELECT count(*)::int FROM pg_stat_activity
                         WHERE datname = current_database() AND wait_event_type = 'Lock'`,
                    )) ?? 0) >= waiters,
                { description: `${waiters} sessions waiting for a lock` },
            );
            await client.query("COMMIT");
            return await pending;
        } finally {
            client.release();
        }
    }

    async function statusOf(orderId: string) {
        return (await getOrder(orderId)).body.status;
    }

    async function storedStatus(orderId: string) {
        const result = await fixtures.database.pool.query<{ status: string }>(
            "SELECT status FROM orders WHERE id = $1",
            [orderId],
        );
        return result.rows[0]?.status;
    }

    async function backdate(orderId: string) {
        await fixtures.database.pool.query(
            `UPDATE orders SET created_at = created_at - interval '11 minutes',
                               expires_at = expires_at - interval '11 minutes'
             WHERE id = $1`,
            [orderId],
        );
    }

    describe("order creation", () => {
        it("snapshots the confirmed checkout, schedules expiry and reserves nothing", async () => {
            const customer = await newCustomer();
            const chair = await newProduct({ inStock: 3 });
            const request = await orderRequest(customer.email, [{ productId: chair.id, quantity: 2 }], ["save10"]);

            const created = await send("/orders", request);

            expect(created.status).toBe(201);
            expect(created.headers.get("cache-control")).toBe("no-store");
            const order = created.body;
            expect(order.status).toBe("pending_payment");
            expect(Date.parse(order.expiresAt) - Date.parse(order.createdAt)).toBe(10 * 60 * 1000);
            expect(order.totals).toMatchObject({ subtotalMinor: 4_000, discountMinor: 400, totalMinor: 4_919 });
            expect(order.lines[0]?.discounts.map((entry) => entry.couponCode)).toEqual(["SAVE10"]);
            expect(await stockOf(chair.id)).toBe(3);
            expect(await count("SELECT count(*)::int FROM coupon_redemptions")).toBe(0);
            expect(await statsOf(customer.id)).toEqual({ completed: 3, abandoned: 1 });

            const job = await fixtures.database.pool.query<{ start_after: Date; singleton_key: string }>(
                `SELECT start_after, singleton_key FROM pgboss.job
                 WHERE name = 'order.expire' AND data->'payload'->>'orderId' = $1`,
                [order.id],
            );
            expect(job.rows).toEqual([{ start_after: new Date(order.expiresAt), singleton_key: order.id }]);
            expect(await getOrder(order.id)).toMatchObject({ status: 200, body: order });
        });

        it("refuses an order whose price changed since the preview", async () => {
            const customer = await newCustomer();
            const lamp = await newProduct();
            const request = await orderRequest(customer.email, [{ productId: lamp.id, quantity: 1 }]);
            await fixtures.database.db.update(products).set({ priceGbpMinor: 2_100n }).where(eq(products.id, lamp.id));

            const created = await send("/orders", request);

            expect(created.status).toBe(409);
            expect(created.body.code).toBe("CHECKOUT_CHANGED");
            expect(await count("SELECT count(*)::int FROM orders WHERE customer_id = $1", customer.id)).toBe(0);
        });

        it.each([
            ["a missing key", null],
            ["an empty key", ""],
            ["a key with spaces", "my key"],
        ])("requires a valid Idempotency-Key header (%s)", async (_, key) => {
            const customer = await newCustomer();
            const created = await send("/orders", { email: customer.email, items: [], fingerprint: "x" }, key);
            expect(created.status).toBe(422);
            expect(created.body.code).toBe("VALIDATION");
        });

        it("replays the stored outcome for the same key and rejects the key for another request", async () => {
            const customer = await newCustomer();
            const desk = await newProduct();
            const request = await orderRequest(customer.email, [{ productId: desk.id, quantity: 1 }]);
            const key = randomUUID();

            const first = await send("/orders", request, key);
            const again = await send("/orders", request, key);
            const different = await send("/orders", { ...request, items: [{ productId: desk.id, quantity: 2 }] }, key);

            expect(first.status).toBe(201);
            expect(again.status).toBe(201);
            expect(again.headers.get("idempotent-replayed")).toBe("true");
            expect(again.body).toEqual(first.body);
            expect(different.status).toBe(409);
            expect(different.body.code).toBe("IDEMPOTENCY_KEY_REUSED");
            expect(await count("SELECT count(*)::int FROM orders WHERE customer_id = $1", customer.id)).toBe(1);
        });

        it("treats a request that only differs in spelling as the same request", async () => {
            const customer = await newCustomer();
            const desk = await newProduct();
            const request = await orderRequest(customer.email, [{ productId: desk.id, quantity: 2 }], ["SAVE10"]);
            const key = randomUUID();

            const first = await send("/orders", request, key);
            const respelled = await send(
                "/orders",
                {
                    ...request,
                    email: `  ${customer.email.toUpperCase()} `,
                    items: [
                        { productId: desk.id, quantity: 1 },
                        { productId: desk.id, quantity: 1 },
                    ],
                    couponCodes: ["save10", "SAVE10"],
                },
                key,
            );

            expect(first.status).toBe(201);
            expect(respelled.headers.get("idempotent-replayed")).toBe("true");
            expect(respelled.body).toEqual(first.body);
        });

        it("creates one order for concurrent requests with the same key", async () => {
            const customer = await newCustomer();
            const desk = await newProduct();
            const request = await orderRequest(customer.email, [{ productId: desk.id, quantity: 1 }]);
            const key = randomUUID();

            const responses = await Promise.all(Array.from({ length: 5 }, () => send("/orders", request, key)));

            expect(responses.map((response) => response.status)).toEqual([201, 201, 201, 201, 201]);
            expect(new Set(responses.map((response) => response.body.id)).size).toBe(1);
            expect(await count("SELECT count(*)::int FROM orders WHERE customer_id = $1", customer.id)).toBe(1);
        });

        it("replays a stored business rejection for the same key", async () => {
            const customer = await newCustomer();
            const desk = await newProduct();
            const request = {
                email: customer.email,
                items: [{ productId: desk.id, quantity: 1 }],
                fingerprint: "v2:0",
            };
            const key = randomUUID();

            const first = await send("/orders", request, key);
            const again = await send("/orders", request, key);

            expect(first.body.code).toBe("CHECKOUT_CHANGED");
            expect(again.status).toBe(409);
            expect(again.headers.get("idempotent-replayed")).toBe("true");
            expect(again.body).toEqual(first.body);
        });
    });

    describe("payment", () => {
        it("confirms the order and applies every effect atomically", async () => {
            const customer = await newCustomer();
            const tv = await newProduct({ category: "electronics", inStock: 4 });
            const order = await placeOrder(customer.email, [{ productId: tv.id, quantity: 3 }], ["SAVE10", "TECH20"]);

            const paid = await pay(order.id);

            expect(paid.status).toBe(201);
            const { paymentAttempt, order: confirmed } = paid.body as unknown as {
                paymentAttempt: Attempt;
                order: Order;
            };
            expect(paymentAttempt).toMatchObject({ status: "succeeded", failureCode: null });
            expect(confirmed.status).toBe("confirmed");
            expect(confirmed.paidAt).not.toBeNull();
            expect(confirmed.totals).toEqual(order.totals);
            expect(await stockOf(tv.id)).toBe(1);
            expect(await statsOf(customer.id)).toEqual({ completed: 4, abandoned: 1 });
            expect(await count("SELECT count(*)::int FROM coupon_redemptions WHERE order_id = $1", order.id)).toBe(2);
            expect(
                await count(
                    `SELECT count(*)::int FROM notifications
                     WHERE order_id = $1 AND type = 'order_confirmation' AND status = 'pending'`,
                    order.id,
                ),
            ).toBe(1);
            expect(
                await count(
                    `SELECT count(*)::int FROM pgboss.job j JOIN notifications n ON n.id = (j.data->'payload'->>'notificationId')::uuid
                     WHERE j.name = 'notification.deliver' AND n.order_id = $1`,
                    order.id,
                ),
            ).toBe(1);
        });

        it("records a declined payment without side effects, then accepts a retry", async () => {
            const customer = await newCustomer();
            const sofa = await newProduct({ inStock: 2 });
            const order = await placeOrder(customer.email, [{ productId: sofa.id, quantity: 2 }], ["SAVE10"]);

            const declined = await pay(order.id, "decline");

            expect(declined.status).toBe(201);
            const failed = declined.body as unknown as { paymentAttempt: Attempt; order: Order };
            expect(failed.paymentAttempt).toMatchObject({ status: "failed", failureCode: "card_declined" });
            expect(failed.order.status).toBe("pending_payment");
            expect(await stockOf(sofa.id)).toBe(2);
            expect(await statsOf(customer.id)).toEqual({ completed: 3, abandoned: 1 });
            expect(await count("SELECT count(*)::int FROM coupon_redemptions WHERE order_id = $1", order.id)).toBe(0);
            expect(failed.order.expiresAt).toBe(order.expiresAt);

            const retried = await pay(order.id);
            expect(retried.status).toBe(201);
            const succeeded = retried.body as unknown as { order: Order };
            expect(succeeded.order.status).toBe("confirmed");
            expect(succeeded.order.paymentAttempts.map((attempt) => attempt.status)).toEqual(["failed", "succeeded"]);
            expect(await stockOf(sofa.id)).toBe(0);
        });

        it("replays a payment for the same key and refuses a second payment", async () => {
            const customer = await newCustomer();
            const desk = await newProduct();
            const order = await placeOrder(customer.email, [{ productId: desk.id, quantity: 1 }]);
            const key = randomUUID();

            const first = await pay(order.id, "success", key);
            const replay = await pay(order.id, "success", key);
            const second = await pay(order.id);

            expect(replay.body).toEqual(first.body);
            expect(replay.headers.get("idempotent-replayed")).toBe("true");
            expect(second.status).toBe(409);
            expect(second.body.code).toBe("ORDER_NOT_PAYABLE");
            const omitted = await pay(order.id, undefined, key);
            expect(omitted.headers.get("idempotent-replayed")).toBe("true");
            const otherOrder = await placeOrder(customer.email, [{ productId: desk.id, quantity: 1 }]);
            const reusedForOther = await pay(otherOrder.id, "success", key);
            expect(reusedForOther.status).toBe(409);
            expect(reusedForOther.body.code).toBe("IDEMPOTENCY_KEY_REUSED");
            expect(await count("SELECT count(*)::int FROM payment_attempts WHERE order_id = $1", order.id)).toBe(1);
            expect(await statsOf(customer.id)).toEqual({ completed: 4, abandoned: 1 });
        });

        it("rejects payment when stock ran out after ordering, without recording an attempt", async () => {
            const first = await newCustomer();
            const second = await newCustomer();
            const lastOne = await newProduct({ inStock: 1 });
            const winner = await placeOrder(first.email, [{ productId: lastOne.id, quantity: 1 }]);
            const loser = await placeOrder(second.email, [{ productId: lastOne.id, quantity: 1 }]);

            expect((await pay(winner.id)).status).toBe(201);
            const rejected = await pay(loser.id);

            expect(rejected.status).toBe(422);
            expect(rejected.body.code).toBe("INSUFFICIENT_STOCK");
            expect((await getOrder(loser.id)).body.status).toBe("pending_payment");
            expect(await count("SELECT count(*)::int FROM payment_attempts WHERE order_id = $1", loser.id)).toBe(0);
            expect(await stockOf(lastOne.id)).toBe(0);
        });

        it("lets stock go negative only for products that allow overselling", async () => {
            const customer = await newCustomer();
            const backorder = await newProduct({ inStock: 1, allowSellingWhenOutOfStock: true });
            const order = await placeOrder(customer.email, [{ productId: backorder.id, quantity: 4 }]);

            expect((await pay(order.id)).status).toBe(201);
            expect(await stockOf(backorder.id)).toBe(-3);
        });

        it("rejects payment of a second order using a coupon the customer has since redeemed", async () => {
            const customer = await newCustomer();
            const desk = await newProduct();
            const first = await placeOrder(customer.email, [{ productId: desk.id, quantity: 1 }], ["SAVE10"]);
            const second = await placeOrder(customer.email, [{ productId: desk.id, quantity: 1 }], ["SAVE10"]);

            expect((await pay(first.id)).status).toBe(201);
            const rejected = await pay(second.id);

            expect(rejected.status).toBe(409);
            expect(rejected.body.code).toBe("COUPON_ALREADY_REDEEMED");
            expect(await count("SELECT count(*)::int FROM payment_attempts WHERE order_id = $1", second.id)).toBe(0);
        });

        it("sells the last unit exactly once when several orders are paid at the same time", async () => {
            const lastOne = await newProduct({ inStock: 1 });
            const orders: Body[] = [];
            for (let index = 0; index < 5; index += 1) {
                const customer = await newCustomer();
                orders.push(await placeOrder(customer.email, [{ productId: lastOne.id, quantity: 1 }]));
            }

            const results = await whileLocked("SELECT 1 FROM products WHERE id = $1 FOR UPDATE", [lastOne.id], 5, () =>
                Promise.all(orders.map((order) => pay(order.id))),
            );

            expect(results.map((result) => result.status).toSorted()).toEqual([201, 422, 422, 422, 422]);
            expect(await stockOf(lastOne.id)).toBe(0);
        });

        it("confirms an order once when it is paid twice at the same time with different keys", async () => {
            const customer = await newCustomer();
            const desk = await newProduct();
            const order = await placeOrder(customer.email, [{ productId: desk.id, quantity: 1 }], ["SAVE10"]);

            const results = await whileLocked(
                "SELECT 1 FROM customers WHERE id = $1 FOR UPDATE",
                [customer.id],
                3,
                () => Promise.all([pay(order.id), pay(order.id), pay(order.id)]),
            );

            expect(results.map((result) => result.status).toSorted()).toEqual([201, 409, 409]);
            expect(results.filter((result) => result.status === 409).map((result) => result.body.code)).toEqual([
                "ORDER_NOT_PAYABLE",
                "ORDER_NOT_PAYABLE",
            ]);
            expect(await statsOf(customer.id)).toEqual({ completed: 4, abandoned: 1 });
            expect(await count("SELECT count(*)::int FROM coupon_redemptions WHERE order_id = $1", order.id)).toBe(1);
        });

        it("returns 404 for an unknown order and 422 for a malformed id", async () => {
            expect((await pay(randomUUID())).status).toBe(404);
            expect((await pay("not-a-uuid")).status).toBe(422);
            expect((await getOrder(randomUUID())).status).toBe(404);
        });
    });

    describe("expiration", () => {
        it("reports the database time each read was decided at, for the payment countdown", async () => {
            const customer = await newCustomer();
            const desk = await newProduct();
            const order = await placeOrder(customer.email, [{ productId: desk.id, quantity: 1 }]);
            expect(order).not.toHaveProperty("serverTime");

            const before = await count("SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS count");
            const read = (await getOrder(order.id)).body as Body & { serverTime: string };
            const after = await count("SELECT ceil(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS count");

            const serverTime = Date.parse(read.serverTime);
            expect(serverTime).toBeGreaterThanOrEqual(Number(before));
            expect(serverTime).toBeLessThanOrEqual(Number(after));
            expect(serverTime).toBeLessThan(Date.parse(read.expiresAt));
        });

        it("refuses payment at the deadline even before the worker runs, and reads as expired", async () => {
            const customer = await newCustomer();
            const desk = await newProduct();
            const order = await placeOrder(customer.email, [{ productId: desk.id, quantity: 1 }]);
            await backdate(order.id);

            const rejected = await pay(order.id);

            expect(rejected.status).toBe(409);
            expect(rejected.body.code).toBe("ORDER_EXPIRED");
            expect((await getOrder(order.id)).body.status).toBe("expired");
            expect(await count("SELECT count(*)::int FROM payment_attempts WHERE order_id = $1", order.id)).toBe(0);
            expect(await statsOf(customer.id)).toEqual({ completed: 3, abandoned: 1 });
        });

        it("refuses a payment that reaches the deadline while waiting for a lock", async () => {
            const customer = await newCustomer();
            const desk = await newProduct();
            const order = await placeOrder(customer.email, [{ productId: desk.id, quantity: 1 }]);
            await fixtures.database.pool.query(
                `UPDATE orders SET expires_at = soon.at, created_at = soon.at - interval '10 minutes'
                 FROM (SELECT clock_timestamp() + interval '1 second' AS at) AS soon
                 WHERE id = $1`,
                [order.id],
            );

            const client = await fixtures.database.pool.connect();
            let rejected: Awaited<ReturnType<typeof pay>>;
            try {
                await client.query("BEGIN");
                await client.query("SELECT 1 FROM products WHERE id = $1 FOR UPDATE", [desk.id]);
                const payment = pay(order.id);
                await waitFor(
                    async () =>
                        (await count(
                            `SELECT count(*)::int FROM pg_stat_activity
                             WHERE datname = current_database() AND wait_event_type = 'Lock'`,
                        )) === 1 &&
                        (await count(
                            "SELECT count(*)::int FROM orders WHERE id = $1 AND expires_at <= clock_timestamp()",
                            order.id,
                        )) === 1,
                    { description: "the payment to wait for the product lock past the deadline" },
                );
                await client.query("COMMIT");
                rejected = await payment;
            } finally {
                client.release();
            }

            expect(rejected.status).toBe(409);
            expect(rejected.body.code).toBe("ORDER_EXPIRED");
            expect(await storedStatus(order.id)).toBe("pending_payment");
            expect(await stockOf(desk.id)).toBe(10);
            expect(await count("SELECT count(*)::int FROM payment_attempts WHERE order_id = $1", order.id)).toBe(0);
        });

        it("expires an overdue order once and counts it as abandoned once", async () => {
            const customer = await newCustomer();
            const desk = await newProduct();
            const overdue = await placeOrder(customer.email, [{ productId: desk.id, quantity: 1 }]);
            const current = await placeOrder(customer.email, [{ productId: desk.id, quantity: 1 }]);
            await backdate(overdue.id);

            const first = await expireDueOrders(fixtures.database.db, { orderId: overdue.id, limit: 1 });
            const repeated = await expireDueOrders(fixtures.database.db, { orderId: overdue.id, limit: 1 });
            const early = await expireDueOrders(fixtures.database.db, { orderId: current.id, limit: 1 });

            expect(first.ok && first.value).toEqual([overdue.id]);
            expect(repeated.ok && repeated.value).toEqual([]);
            expect(early.ok && early.value).toEqual([]);
            expect(await statsOf(customer.id)).toEqual({ completed: 3, abandoned: 2 });
            const expired = await getOrder(overdue.id);
            expect(expired.body).toMatchObject({ status: "expired", paidAt: null });
            expect((await pay(overdue.id)).body.code).toBe("ORDER_EXPIRED");
            expect((await getOrder(current.id)).body.status).toBe("pending_payment");
        });

        it("never expires a paid order, and skips an order whose payment holds the lock", async () => {
            const customer = await newCustomer();
            const desk = await newProduct();
            const paid = await placeOrder(customer.email, [{ productId: desk.id, quantity: 1 }]);
            const inFlight = await placeOrder(customer.email, [{ productId: desk.id, quantity: 1 }]);
            expect((await pay(paid.id)).status).toBe(201);
            await fixtures.database.pool.query(
                `UPDATE orders SET created_at = created_at - interval '11 minutes',
                                   expires_at = expires_at - interval '11 minutes',
                                   paid_at = paid_at - interval '11 minutes'
                 WHERE id = $1`,
                [paid.id],
            );
            await backdate(inFlight.id);

            const client = await fixtures.database.pool.connect();
            try {
                await client.query("BEGIN");
                await client.query("SELECT id FROM orders WHERE id = $1 FOR UPDATE", [inFlight.id]);
                const swept = await expireDueOrders(fixtures.database.db, { limit: 100 });
                expect(swept.ok && swept.value).not.toContain(inFlight.id);
                expect(swept.ok && swept.value).not.toContain(paid.id);
                await client.query("ROLLBACK");
            } finally {
                client.release();
            }
            expect((await getOrder(paid.id)).body.status).toBe("confirmed");
        });

        describe("worker", () => {
            let worker: Worker;
            let producer: QueueClient;

            beforeAll(async () => {
                producer = createQueueClient({
                    connectionString: fixtures.connectionString,
                    applicationName: "orders-test-producer",
                    maxConnections: 1,
                    role: "producer",
                });
                await producer.start();
                worker = await startWorker({
                    connectionString: fixtures.connectionString,
                    applicationName: "orders-test-worker",
                    databasePoolMax: 2,
                    queuePoolMax: 2,
                    handlers: createHandlers({ sweepBatchSize: 1 }),
                    logger: createLogger({ service: "orders-test-worker", level: "silent" }),
                    pollingIntervalSeconds: 0.5,
                });
            });

            afterAll(async () => {
                await worker?.stop();
                await producer?.stop({ graceful: false });
            });

            it("runs the order's own expiration job when it comes due", async () => {
                const customer = await newCustomer();
                const desk = await newProduct();
                const order = await placeOrder(customer.email, [{ productId: desk.id, quantity: 1 }]);
                await backdate(order.id);
                await fixtures.database.pool.query(
                    `UPDATE pgboss.job SET start_after = now()
                     WHERE name = 'order.expire' AND singleton_key = $1`,
                    [order.id],
                );

                await waitFor(async () => (await storedStatus(order.id)) === "expired", {
                    description: "the expiration job to expire the order",
                });
                expect(await statusOf(order.id)).toBe("expired");
                expect(await statsOf(customer.id)).toEqual({ completed: 3, abandoned: 2 });
            });

            it("recovers overdue orders through the sweep, batch after batch", async () => {
                const customer = await newCustomer();
                const desk = await newProduct();
                const first = await placeOrder(customer.email, [{ productId: desk.id, quantity: 1 }]);
                const second = await placeOrder(customer.email, [{ productId: desk.id, quantity: 1 }]);
                await backdate(first.id);
                await backdate(second.id);

                await producer.send(overdueOrdersSweepQueue.name, toJobData(overdueOrdersSweepQueue, {}));

                await waitFor(
                    async () =>
                        (await storedStatus(first.id)) === "expired" && (await storedStatus(second.id)) === "expired",
                    { description: "the sweep to expire both orders" },
                );
                expect(await statsOf(customer.id)).toEqual({ completed: 3, abandoned: 3 });
            });

            it("registers the sweep schedule during provisioning", async () => {
                const schedules = await fixtures.database.db.execute<{ name: string; cron: string }>(
                    sql`SELECT name, cron FROM pgboss.schedule WHERE name = ${overdueOrdersSweepQueue.name}`,
                );
                expect(schedules.rows).toEqual([{ name: "order.expire-overdue", cron: "* * * * *" }]);
            });
        });
    });
});
