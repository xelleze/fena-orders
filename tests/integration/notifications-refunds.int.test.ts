import { randomUUID } from "node:crypto";
import { recoverNotificationJobs } from "@orders/application/notifications";
import { recoverRefundJobs, type RefundProvider } from "@orders/application/refunds";
import { coupons, customers, products } from "@orders/db/schema";
import { orderReference } from "@orders/domain/order";
import {
    createQueueClient,
    notificationDeliveryQueue,
    notificationRecoveryQueue,
    orderExpirationQueue,
    type QueueClient,
    refundProcessingQueue,
    refundRecoveryQueue,
    toJobData,
} from "@orders/queue";
import { createLogger } from "@orders/telemetry";
import { startWorker, type Worker } from "@orders/worker";
import { createHandlers } from "@orders/worker/handlers";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMigratedDatabase, startApi, type ApiProcess } from "../support/api";
import { waitFor } from "../support/wait";

type Json = Record<string, any>;
type Response = { status: number; headers: Headers; body: Json };

let refundMode: "succeed" | "fail_once" | "reject" = "succeed";
const refundCalls = new Map<string, number>();

const scriptedRefunds: RefundProvider = {
    id: "scripted",
    refund({ refundRequestId }) {
        const calls = (refundCalls.get(refundRequestId) ?? 0) + 1;
        refundCalls.set(refundRequestId, calls);
        if (refundMode === "reject") {
            return Promise.resolve({ status: "permanent_failure", code: "refund_rejected" });
        }
        if (refundMode === "fail_once" && calls === 1) {
            return Promise.resolve({ status: "temporary_failure", code: "provider_unavailable" });
        }
        return Promise.resolve({ status: "succeeded", reference: `scripted_${refundRequestId}` });
    },
};

describe("notifications, refunds and order management", () => {
    let fixtures: Awaited<ReturnType<typeof createMigratedDatabase>>;
    let api: ApiProcess;
    let producer: QueueClient;
    let worker: Worker;
    let sequence = 0;

    beforeAll(async () => {
        fixtures = await createMigratedDatabase("notifications");
        await fixtures.database.db.insert(coupons).values({ code: "SAVE10", discountRateBps: 1_000, category: null });
        producer = createQueueClient({
            connectionString: fixtures.connectionString,
            applicationName: "notifications-test-producer",
            maxConnections: 1,
            role: "producer",
        });
        await producer.start();
        for (const queue of [notificationDeliveryQueue, refundProcessingQueue]) {
            await producer.updateQueue(queue.name, { retryDelay: 1, retryBackoff: false });
        }
        api = await startApi(fixtures.connectionString, { DATABASE_POOL_MAX: "10" });
        worker = await startTestWorker();
    });

    function startTestWorker() {
        return startWorker({
            connectionString: fixtures.connectionString,
            applicationName: "notifications-test-worker",
            databasePoolMax: 4,
            queuePoolMax: 2,
            handlers: createHandlers({ providerTimeoutMs: 300, refunds: scriptedRefunds }),
            logger: createLogger({ service: "notifications-test-worker", level: "silent" }),
            pollingIntervalSeconds: 0.5,
        });
    }

    afterAll(async () => {
        await worker?.stop();
        await producer?.stop({ graceful: false });
        await api?.stop();
        await fixtures?.drop();
    });

    async function newCustomer(tag = "") {
        sequence += 1;
        const [customer] = await fixtures.database.db
            .insert(customers)
            .values({
                id: `cus-n${sequence}`,
                name: `Notified ${sequence}`,
                email: `notified${sequence}${tag === "" ? "" : `+${tag}`}@example.com`,
                deliveryCountry: "IE",
                orderCurrency: "EUR",
                completedOrdersCount: 2,
                abandonedOrdersCount: 1,
            })
            .returning();
        if (customer === undefined) throw new Error("customer not created");
        return customer;
    }

    async function newProduct() {
        sequence += 1;
        const [product] = await fixtures.database.db
            .insert(products)
            .values({
                id: `prd-n${sequence}`,
                name: `Lamp <${sequence}>`,
                shortDescription: "A lamp",
                category: "furniture",
                inStock: 5,
                priceGbpMinor: 2_000n,
                priceEurMinor: 2_300n,
            })
            .returning();
        if (product === undefined) throw new Error("product not created");
        return product;
    }

    async function post(path: string, body: unknown = {}, key: string | null = randomUUID()): Promise<Response> {
        const response = await api.post(path, body, {
            headers: { "content-type": "application/json", ...(key === null ? {} : { "idempotency-key": key }) },
        });
        return { status: response.status, headers: response.headers, body: (await response.json()) as Json };
    }

    async function get(path: string) {
        const response = await api.get(path);
        return { status: response.status, body: (await response.json()) as Json };
    }

    async function paidOrder(tag = "", couponCodes: string[] = []) {
        const customer = await newCustomer(tag);
        const product = await newProduct();
        const request = { email: customer.email, items: [{ productId: product.id, quantity: 2 }], couponCodes };
        const preview = await api.post("/checkout/preview", request);
        const { fingerprint } = (await preview.json()) as { fingerprint: string };
        const created = await post("/orders", { ...request, fingerprint });
        expect(created.status).toBe(201);
        const paid = await post(`/orders/${created.body.id}/payments`);
        expect(paid.status).toBe(201);
        return { customer, product, order: paid.body.order as Json };
    }

    const details = async (orderId: string) => (await get(`/orders/${orderId}`)).body;

    async function notificationOf(orderId: string, type: string) {
        return (await details(orderId)).notifications.find((entry: Json) => entry.type === type) as Json | undefined;
    }

    function settledNotification(orderId: string, type = "order_confirmation") {
        return waitFor(
            async () => {
                const notification = await notificationOf(orderId, type);
                return notification?.status === "sent" || notification?.status === "failed" ? notification : undefined;
            },
            { description: `the ${type} notification to settle` },
        );
    }

    function settledRefund(orderId: string) {
        return waitFor(
            async () => {
                const order = await details(orderId);
                const status = order.refund.status as string | null;
                return status === "succeeded" || status === "failed" ? order : undefined;
            },
            { description: "the refund to settle" },
        );
    }

    async function jobsFor(queue: string, singletonKey: string) {
        const jobs = await fixtures.database.pool.query(
            `SELECT state, retry_count, output->>'reason' AS reason FROM pgboss.job
             WHERE name = $1 AND singleton_key = $2 ORDER BY created_on`,
            [queue, singletonKey],
        );
        return jobs.rows;
    }

    async function count(query: string, ...values: unknown[]) {
        const result = await fixtures.database.pool.query<{ count: number }>(query, values);
        return result.rows[0]?.count;
    }

    describe("notifications", () => {
        it("enqueues the confirmation with the payment and delivers it asynchronously", async () => {
            const { order } = await paidOrder();

            const notification = await settledNotification(order.id);

            expect(notification).toMatchObject({ status: "sent", attemptCount: 1, lastFailureCode: null });
            const deliveries = await fixtures.database.pool.query<{
                subject: string;
                html_body: string;
                text_body: string;
            }>("SELECT subject, html_body, text_body FROM email_deliveries WHERE notification_id = $1", [
                notification.id,
            ]);
            const [delivery] = deliveries.rows;
            expect(delivery?.subject).toBe(`Order confirmed: ${orderReference(order.id)}`);
            expect(delivery?.text_body).toContain(
                `Total paid (incl. VAT): €${(order.totals.totalMinor / 100).toFixed(2)}`,
            );
            expect(delivery?.html_body).toContain("Lamp &lt;");
            expect(delivery?.html_body).not.toContain("Lamp <");
        });

        it.each([
            ["temporary failures", "email-flaky", 3, "provider_unavailable"],
            ["a provider timeout", "email-timeout", 2, "timeout"],
        ])("retries after %s and then delivers", async (_, tag, attempts, failureCode) => {
            const { order } = await paidOrder(tag);

            const notification = await settledNotification(order.id);

            expect(notification).toMatchObject({
                status: "sent",
                attemptCount: attempts,
                lastFailureCode: failureCode,
            });
        });

        it("fails after five temporary failures without touching the paid order", async () => {
            const { order } = await paidOrder("email-down");

            const notification = await settledNotification(order.id);

            expect(notification).toMatchObject({ status: "failed", attemptCount: 5, availableActions: ["retry"] });
            expect(await details(order.id)).toMatchObject({ status: "confirmed", paymentStatus: "paid" });
            expect(await jobsFor(notificationDeliveryQueue.name, `${notification.id}:1`)).toEqual([
                { state: "failed", retry_count: 4, reason: "permanent_failure" },
            ]);
            const retention = await fixtures.database.pool.query<{ name: string; deletion_seconds: number }>(
                "SELECT name, deletion_seconds FROM pgboss.queue WHERE name = ANY($1) ORDER BY name",
                [[notificationDeliveryQueue.name, orderExpirationQueue.name, refundProcessingQueue.name]],
            );
            expect(retention.rows.map((row) => row.deletion_seconds)).toEqual([
                30 * 24 * 60 * 60,
                30 * 24 * 60 * 60,
                30 * 24 * 60 * 60,
            ]);
        });

        it("does not retry a permanent failure, and a manual retry starts a new cycle for the same notification", async () => {
            const { order } = await paidOrder("email-bounce");
            const failed = await settledNotification(order.id);
            expect(failed).toMatchObject({ status: "failed", attemptCount: 1, lastFailureCode: "recipient_rejected" });
            expect((await details(order.id)).status).toBe("confirmed");

            const retried = await post(`/orders/${order.id}/notifications/${failed.id}/retry`, {}, null);
            expect(retried.status).toBe(202);
            expect(retried.body).toEqual({ id: failed.id, status: "pending", generation: 2 });

            const refailed = await waitFor(
                async () => {
                    const notification = await notificationOf(order.id, "order_confirmation");
                    return notification?.status === "failed" && notification.executionGeneration >= 2
                        ? notification
                        : undefined;
                },
                { description: "the retried notification to fail again" },
            );
            expect(refailed.id).toBe(failed.id);
            expect(refailed.attemptCount).toBe(1);
        });

        it("refuses to retry a notification that has not failed", async () => {
            const { order } = await paidOrder();
            const sent = await settledNotification(order.id);

            const retried = await post(`/orders/${order.id}/notifications/${sent.id}/retry`, {}, null);
            const unknown = await post(`/orders/${order.id}/notifications/${randomUUID()}/retry`, {}, null);

            expect(retried.status).toBe(409);
            expect(retried.body.code).toBe("NOTIFICATION_NOT_RETRYABLE");
            expect(unknown.status).toBe(404);
        });

        it("ignores duplicate and stale jobs", async () => {
            const { order } = await paidOrder();
            const sent = await settledNotification(order.id);

            const jobIds = await Promise.all(
                [1, 7].map((generation) =>
                    producer.send(
                        notificationDeliveryQueue.name,
                        toJobData(notificationDeliveryQueue, { notificationId: sent.id, generation }),
                        { singletonKey: `${sent.id}:${generation}` },
                    ),
                ),
            );
            await waitFor(
                async () =>
                    (await count(
                        "SELECT count(*)::int FROM pgboss.job WHERE id = ANY($1::uuid[]) AND state = 'completed'",
                        jobIds,
                    )) === 2,
                { description: "the duplicate jobs to complete" },
            );

            expect(await notificationOf(order.id, "order_confirmation")).toMatchObject({
                status: "sent",
                attemptCount: 1,
            });
            expect(await count("SELECT count(*)::int FROM email_deliveries WHERE notification_id = $1", sent.id)).toBe(
                1,
            );
        });

        it("takes over an attempt whose worker died holding the lease", async () => {
            await worker.stop();
            const { order } = await paidOrder();
            await fixtures.database.pool.query(
                `UPDATE notifications
                 SET status = 'processing', attempt_count = 1, lease_token = gen_random_uuid(),
                     lease_expires_at = now() - interval '1 second'
                 WHERE order_id = $1`,
                [order.id],
            );

            worker = await startTestWorker();

            expect(await settledNotification(order.id)).toMatchObject({ status: "sent", attemptCount: 2 });
        });
    });

    describe("refunds", () => {
        it("refunds the full payment asynchronously, keeps stock, coupons and counters, and emails the customer", async () => {
            refundMode = "succeed";
            const { customer, product, order } = await paidOrder("", ["SAVE10"]);
            await settledNotification(order.id);
            const key = randomUUID();

            const accepted = await post(`/orders/${order.id}/refunds`, {}, key);
            const replayed = await post(`/orders/${order.id}/refunds`, {}, key);

            expect(accepted.status).toBe(202);
            expect(accepted.body).toMatchObject({ orderId: order.id, status: "pending" });
            expect(replayed.headers.get("idempotent-replayed")).toBe("true");
            expect(replayed.body).toEqual(accepted.body);
            expect((await details(order.id)).availableActions).toEqual([]);

            const refunded = await settledRefund(order.id);
            expect(refunded).toMatchObject({
                status: "refunded",
                paymentStatus: "refunded",
                availableActions: [],
                customer: { completedOrdersCount: 3, abandonedOrdersCount: 1 },
                refund: {
                    status: "succeeded",
                    completed: {
                        amountMinor: order.totals.totalMinor,
                        currency: "EUR",
                        refundRequestId: accepted.body.id,
                    },
                },
            });
            const [stock] = await fixtures.database.db.select().from(products).where(eq(products.id, product.id));
            expect(stock?.inStock).toBe(3);
            expect(
                await count("SELECT count(*)::int FROM coupon_redemptions WHERE customer_id = $1", customer.id),
            ).toBe(1);

            const email = await settledNotification(order.id, "refund_confirmation");
            expect(email.status).toBe("sent");
            const delivery = await fixtures.database.pool.query<{ text_body: string }>(
                "SELECT text_body FROM email_deliveries WHERE notification_id = $1",
                [email.id],
            );
            expect(delivery.rows[0]?.text_body).toContain(`Refund reference: ${refunded.refund.completed.id}`);

            const second = await post(`/orders/${order.id}/refunds`);
            expect(second.status).toBe(409);
            expect(second.body.code).toBe("ORDER_NOT_REFUNDABLE");
        });

        it("accepts one of two simultaneous refund requests", async () => {
            refundMode = "succeed";
            const { order } = await paidOrder();

            const results = await Promise.all([
                post(`/orders/${order.id}/refunds`),
                post(`/orders/${order.id}/refunds`),
            ]);

            expect(results.map((result) => result.status).toSorted()).toEqual([202, 409]);
            expect(results.find((result) => result.status === 409)?.body.code).toBe("REFUND_IN_PROGRESS");
            await settledRefund(order.id);
            expect(
                await count(
                    "SELECT count(*)::int FROM refunds r JOIN payment_attempts p ON p.id = r.payment_attempt_id WHERE p.order_id = $1",
                    order.id,
                ),
            ).toBe(1);
        });

        it("refuses unpaid orders and payments older than 30 days", async () => {
            const customer = await newCustomer();
            const product = await newProduct();
            const request = { email: customer.email, items: [{ productId: product.id, quantity: 1 }] };
            const { fingerprint } = (await (await api.post("/checkout/preview", request)).json()) as {
                fingerprint: string;
            };
            const unpaid = await post("/orders", { ...request, fingerprint });
            const { order: old } = await paidOrder();
            await fixtures.database.pool.query(
                `UPDATE orders SET created_at = created_at - interval '30 days 1 minute',
                                   expires_at = expires_at - interval '30 days 1 minute',
                                   paid_at = paid_at - interval '30 days 1 minute'
                 WHERE id = $1`,
                [old.id],
            );

            const notPaid = await post(`/orders/${unpaid.body.id}/refunds`);
            const tooLate = await post(`/orders/${old.id}/refunds`);

            expect(notPaid.body.code).toBe("ORDER_NOT_REFUNDABLE");
            expect(tooLate.status).toBe(409);
            expect(tooLate.body.code).toBe("REFUND_WINDOW_CLOSED");
            expect((await details(old.id)).availableActions).toEqual([]);
            expect((await details(unpaid.body.id)).availableActions).toEqual(["pay"]);
        });

        it("retries a temporary provider failure", async () => {
            refundMode = "fail_once";
            const { order } = await paidOrder();

            await post(`/orders/${order.id}/refunds`);
            const refunded = await settledRefund(order.id);

            expect(refunded.refund.requests).toMatchObject([
                { status: "succeeded", attemptCount: 2, failureCode: null },
            ]);
            expect(refunded.status).toBe("refunded");
        });

        it("keeps the order paid after a rejected refund and recovers the same request, even after the window", async () => {
            refundMode = "reject";
            const { order } = await paidOrder("email-bounce");

            const accepted = await post(`/orders/${order.id}/refunds`);
            const rejected = await settledRefund(order.id);
            const requestId = accepted.body.id as string;

            expect(rejected).toMatchObject({
                status: "confirmed",
                paymentStatus: "paid",
                availableActions: [],
                refund: {
                    status: "failed",
                    requests: [
                        {
                            id: requestId,
                            status: "failed",
                            attemptCount: 1,
                            failureCode: "refund_rejected",
                            availableActions: ["retry"],
                        },
                    ],
                },
            });
            expect(await jobsFor(refundProcessingQueue.name, `${requestId}:1`)).toEqual([
                { state: "failed", retry_count: 0, reason: "permanent_failure" },
            ]);
            const another = await post(`/orders/${order.id}/refunds`);
            expect(another.status).toBe(409);
            expect(another.body.code).toBe("REFUND_RECOVERY_REQUIRED");

            await fixtures.database.pool.query(
                `UPDATE orders SET created_at = created_at - interval '31 days', expires_at = expires_at - interval '31 days',
                                   paid_at = paid_at - interval '31 days'
                 WHERE id = $1`,
                [order.id],
            );
            refundMode = "succeed";
            const retried = await post(`/orders/${order.id}/refunds/${requestId}/retry`, {}, null);
            expect(retried.status).toBe(202);
            expect(retried.body).toEqual({ id: requestId, status: "pending", generation: 2 });

            await waitFor(async () => (await details(order.id)).status === "refunded", {
                description: "the recovered request to refund the order",
            });
            const refunded = await details(order.id);
            expect(refunded.refund.requests).toMatchObject([
                { id: requestId, status: "succeeded", executionGeneration: 2, attemptCount: 1, availableActions: [] },
            ]);
            expect(refunded.refund.completed.refundRequestId).toBe(requestId);
            expect(refundCalls.get(requestId)).toBe(2);
            const again = await post(`/orders/${order.id}/refunds/${requestId}/retry`, {}, null);
            expect(again.status).toBe(409);
            expect(again.body.code).toBe("REFUND_NOT_RETRYABLE");

            const email = await settledNotification(order.id, "refund_confirmation");
            expect(email.status).toBe("failed");
            expect((await details(order.id)).status).toBe("refunded");
        });
    });

    describe("recovery sweeps", () => {
        it("resends lost jobs once, keeping attempt budgets and generations", async () => {
            refundMode = "succeed";
            await worker.stop();
            const { order: lost } = await paidOrder();
            const { order: exhausted } = await paidOrder();
            const { order: refunding } = await paidOrder();
            const refund = await post(`/orders/${refunding.id}/refunds`);
            const lostNotification = await notificationOf(lost.id, "order_confirmation");
            const exhaustedNotification = await notificationOf(exhausted.id, "order_confirmation");
            if (lostNotification === undefined || exhaustedNotification === undefined) throw new Error("missing");
            await fixtures.database.pool.query("UPDATE notifications SET attempt_count = 2 WHERE id = $1", [
                lostNotification.id,
            ]);
            await fixtures.database.pool.query(
                `UPDATE notifications SET status = 'processing', attempt_count = 5, lease_token = gen_random_uuid(),
                                          lease_expires_at = now() - interval '1 second'
                 WHERE id = $1`,
                [exhaustedNotification.id],
            );
            await fixtures.database.pool.query("DELETE FROM pgboss.job WHERE singleton_key = ANY($1)", [
                [`${lostNotification.id}:1`, `${exhaustedNotification.id}:1`, `${refund.body.id}:1`],
            ]);

            const sweep = () =>
                Promise.all([
                    recoverNotificationJobs({ db: fixtures.database.db, queue: producer }, 100),
                    recoverRefundJobs({ db: fixtures.database.db, queue: producer }, 100),
                ]);
            await sweep();
            await sweep();

            for (const key of [`${lostNotification.id}:1`, `${exhaustedNotification.id}:1`, `${refund.body.id}:1`]) {
                expect(await count("SELECT count(*)::int FROM pgboss.job WHERE singleton_key = $1", key)).toBe(1);
            }
            worker = await startTestWorker();

            expect(await settledNotification(lost.id)).toMatchObject({
                status: "sent",
                attemptCount: 3,
                executionGeneration: 1,
            });
            expect(await settledNotification(exhausted.id)).toMatchObject({
                status: "failed",
                attemptCount: 5,
                lastFailureCode: "lease_expired",
            });
            expect(await settledRefund(refunding.id)).toMatchObject({ status: "refunded" });
        });

        it("registers both sweeps to run every minute", async () => {
            const schedules = await fixtures.database.pool.query<{ name: string; cron: string }>(
                "SELECT name, cron FROM pgboss.schedule WHERE name = ANY($1) ORDER BY name",
                [[notificationRecoveryQueue.name, refundRecoveryQueue.name]],
            );
            expect(schedules.rows).toEqual([
                { name: "notification.recover", cron: "* * * * *" },
                { name: "refund.recover", cron: "* * * * *" },
            ]);
        });
    });

    describe("order management", () => {
        it("lists orders newest first with status filters, search and cursor pagination", async () => {
            const customer = await newCustomer();
            const product = await newProduct();
            const request = { email: customer.email, items: [{ productId: product.id, quantity: 1 }] };
            const ids: string[] = [];
            for (let index = 0; index < 3; index += 1) {
                const { fingerprint } = (await (await api.post("/checkout/preview", request)).json()) as {
                    fingerprint: string;
                };
                ids.push((await post("/orders", { ...request, fingerprint })).body.id as string);
            }
            await post(`/orders/${ids[2]}/payments`);
            await fixtures.database.pool.query(
                `UPDATE orders SET created_at = created_at - interval '11 minutes', expires_at = expires_at - interval '11 minutes'
                 WHERE id = $1`,
                [ids[0]],
            );
            const search = encodeURIComponent(customer.email.toUpperCase());

            const first = await get(`/orders?search=${search}&limit=2`);
            const second = await get(`/orders?search=${search}&limit=2&cursor=${first.body.nextCursor}`);
            const expired = await get(`/orders?search=${search}&status=expired`);
            const pending = await get(`/orders?search=${search}&status=pending_payment`);
            const byId = await get(`/orders?search=${ids[1]}`);

            expect(first.body.items.map((item: Json) => item.id)).toEqual([ids[2], ids[1]]);
            expect(first.body.items[0]).toMatchObject({
                status: "confirmed",
                paymentStatus: "paid",
                refundStatus: null,
                customer: { email: customer.email },
            });
            expect(second.body).toMatchObject({ items: [{ id: ids[0], status: "expired" }], nextCursor: null });
            expect(expired.body.items.map((item: Json) => item.id)).toEqual([ids[0]]);
            expect(pending.body.items.map((item: Json) => item.id)).toEqual([ids[1]]);
            expect(byId.body.items.map((item: Json) => item.id)).toEqual([ids[1]]);
            expect((await get("/orders?cursor=bm90LWEtdXVpZA")).status).toBe(422);
            expect((await get("/orders?status=lost")).status).toBe(422);
        });

        it("finds orders by the displayed reference and lists every order sharing it", async () => {
            const customer = await newCustomer();
            const product = await newProduct();
            const request = { email: customer.email, items: [{ productId: product.id, quantity: 1 }] };
            const { fingerprint } = (await (await api.post("/checkout/preview", request)).json()) as {
                fingerprint: string;
            };
            const id = (await post("/orders", { ...request, fingerprint })).body.id as string;
            const twin = `00000000${id.slice(8)}`;
            await fixtures.database.pool.query(
                `INSERT INTO orders
                 SELECT (jsonb_populate_record(NULL::orders, to_jsonb(orders) || jsonb_build_object('id', $2::uuid))).*
                 FROM orders WHERE id = $1`,
                [id, twin],
            );
            const reference = orderReference(id);

            const upper = await get(`/orders?search=${reference}`);
            const lower = await get(`/orders?search=${reference.toLowerCase()}`);
            const partial = await get(`/orders?search=${reference.slice(1)}`);

            expect(upper.body.items.map((item: Json) => item.id)).toEqual([id, twin]);
            expect(lower.body.items.map((item: Json) => item.id)).toEqual([id, twin]);
            expect(partial.body.items).toEqual([]);
        });
    });
});
