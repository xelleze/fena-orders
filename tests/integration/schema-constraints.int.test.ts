import { createDatabase, type Database, type TX } from "@orders/db";
import {
    couponRedemptions,
    customers,
    emailDeliveries,
    exchangeRates,
    idempotencyKeys,
    orderItemDiscounts,
    orderItems,
    orders,
    paymentAttempts,
    products,
    refundRequests,
    refunds,
} from "@orders/db/schema";
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
    customerValues,
    insert,
    orderItemValues,
    orderValues,
    paidOrder,
    paymentValues,
    productValues,
    uniqueSuffix,
} from "../support/business";
import { inRollback, rejection } from "../support/rollback";
import { TEST_DATABASE_URL } from "../support/test-database";

describe("database schema constraints", () => {
    let database: Database;

    beforeAll(() => {
        database = createDatabase({
            connectionString: TEST_DATABASE_URL,
            maxConnections: 2,
            applicationName: "orders-test-schema",
        });
    });

    afterAll(async () => {
        await database.close();
    });

    const scenario = (name: string, fn: (tx: TX) => Promise<void>) => it(name, () => inRollback(database.db, fn));

    describe("customers", () => {
        scenario("preserves supplied text ids and accepts every country/currency combination", async (tx) => {
            const suffix = uniqueSuffix();
            const combinations = [
                ["GB", "GBP"],
                ["GB", "EUR"],
                ["IE", "EUR"],
                ["IE", "GBP"],
            ] as const;

            for (const [deliveryCountry, orderCurrency] of combinations) {
                const id = `cus_${deliveryCountry}-${orderCurrency}.${suffix}`;
                const created = await insert.customer(tx, { id, deliveryCountry, orderCurrency });
                expect(created).toMatchObject({ id, deliveryCountry, orderCurrency });
            }
        });

        scenario("rejects an email equal to an existing one after case folding, and untrimmed emails", async (tx) => {
            const existing = await insert.customer(tx, { email: `Shared.${uniqueSuffix()}@Example.com` });
            expect(existing.emailNormalized).toBe(existing.email.toLowerCase());

            const folded = await rejection(tx, (sp) =>
                sp.insert(customers).values(customerValues({ email: existing.email.toUpperCase() })),
            );
            expect(folded.constraint).toBe("customers_email_normalized_key");

            const padded = await rejection(tx, (sp) =>
                sp.insert(customers).values(customerValues({ email: ` ${existing.email}` })),
            );
            expect(padded.constraint).toBe("customers_email_check");
        });

        scenario("rejects unknown delivery countries and currencies", async (tx) => {
            const id = `test-cus-${uniqueSuffix()}`;
            const insertRaw = (country: string, currency: string) =>
                rejection(tx, (sp) =>
                    sp.execute(sql`INSERT INTO customers (id, name, email, delivery_country, order_currency)
                                   VALUES (${id}, 'X', ${`${id}@example.com`}, ${country}, ${currency})`),
                );

            expect((await insertRaw("FR", "GBP")).pgCode).toBe("22P02");
            expect((await insertRaw("GB", "USD")).pgCode).toBe("22P02");
        });

        scenario("preserves historical counters and rejects negative ones", async (tx) => {
            const created = await insert.customer(tx, { completedOrdersCount: 17, abandonedOrdersCount: 4 });
            expect(created).toMatchObject({ completedOrdersCount: 17, abandonedOrdersCount: 4 });

            const error = await rejection(tx, (sp) =>
                sp.insert(customers).values(customerValues({ abandonedOrdersCount: -1 })),
            );
            expect(error.constraint).toBe("customers_abandoned_orders_count_check");
        });
    });

    describe("products", () => {
        scenario("keeps missing prices distinct from explicit zero prices", async (tx) => {
            const missing = await insert.product(tx, { priceGbpMinor: null, priceEurMinor: null });
            const zero = await insert.product(tx, { priceGbpMinor: 0n, priceEurMinor: 0n });
            const gbpOnly = await insert.product(tx, { priceGbpMinor: 1_299n, priceEurMinor: null });

            expect(missing).toMatchObject({ priceGbpMinor: null, priceEurMinor: null });
            expect(zero).toMatchObject({ priceGbpMinor: 0n, priceEurMinor: 0n });
            expect(gbpOnly).toMatchObject({ priceGbpMinor: 1_299n, priceEurMinor: null });

            const error = await rejection(tx, (sp) =>
                sp.insert(products).values(productValues({ priceEurMinor: -1n })),
            );
            expect(error.constraint).toBe("products_price_eur_minor_check");
        });

        scenario("rejects negative stock when overselling is not allowed", async (tx) => {
            const error = await rejection(tx, (sp) =>
                sp.insert(products).values(productValues({ inStock: -1, allowSellingWhenOutOfStock: false })),
            );
            expect(error.constraint).toBe("products_in_stock_check");
        });

        scenario("accepts negative stock when overselling is allowed, but not once it is disallowed", async (tx) => {
            const oversold = await insert.product(tx, { inStock: -3, allowSellingWhenOutOfStock: true });
            expect(oversold.inStock).toBe(-3);

            const disallow = await rejection(tx, (sp) =>
                sp.update(products).set({ allowSellingWhenOutOfStock: false }).where(eq(products.id, oversold.id)),
            );
            expect(disallow.constraint).toBe("products_in_stock_check");
        });
    });

    describe("coupons", () => {
        scenario("rejects codes that collide after case folding", async (tx) => {
            const coupon = await insert.coupon(tx, { code: `Spring${uniqueSuffix()}` });
            expect(coupon.codeNormalized).toBe(coupon.code.toUpperCase());

            const error = await rejection(tx, (sp) =>
                sp.execute(
                    sql`INSERT INTO coupons (code, discount_rate_bps) VALUES (${coupon.code.toLowerCase()}, 500)`,
                ),
            );
            expect(error.constraint).toBe("coupons_code_normalized_key");
        });

        scenario("accepts only 1–64 ASCII letters, digits, hyphens and underscores", async (tx) => {
            const accepted = await insert.coupon(tx, { code: `spring-sale_${uniqueSuffix()}` });
            expect(accepted.codeNormalized).toBe(accepted.code.toUpperCase());
            await insert.coupon(tx, { code: "X".repeat(64) });

            for (const code of ["straße", "WEL COME", "a.b", "\uFB00", "\u0131", "\u212A", "X".repeat(65)]) {
                const error = await rejection(tx, (sp) => insert.coupon(sp, { code }));
                expect(error.constraint, code).toBe("coupons_code_format_check");
            }
        });

        scenario("accepts rates strictly between 0% and 100% only", async (tx) => {
            await insert.coupon(tx, { discountRateBps: 1 });
            await insert.coupon(tx, { discountRateBps: 9_999 });

            for (const discountRateBps of [0, 10_000, -500]) {
                const error = await rejection(tx, (sp) => insert.coupon(sp, { discountRateBps }));
                expect(error.constraint, String(discountRateBps)).toBe("coupons_discount_rate_bps_check");
            }
        });

        scenario("allows one redemption per customer and coupon", async (tx) => {
            const customer = await insert.customer(tx);
            const coupon = await insert.coupon(tx);
            const order = await insert.order(tx, customer);
            const secondOrder = await insert.order(tx, customer);
            await tx
                .insert(couponRedemptions)
                .values({ customerId: customer.id, couponId: coupon.id, orderId: order.id });

            const error = await rejection(tx, (sp) =>
                sp
                    .insert(couponRedemptions)
                    .values({ customerId: customer.id, couponId: coupon.id, orderId: secondOrder.id }),
            );
            expect(error.constraint).toBe("coupon_redemptions_customer_id_coupon_id_key");
        });

        scenario("rejects a redemption whose order belongs to a different customer", async (tx) => {
            const customer = await insert.customer(tx);
            const otherOrder = await insert.order(tx, await insert.customer(tx));
            const coupon = await insert.coupon(tx);

            const error = await rejection(tx, (sp) =>
                sp
                    .insert(couponRedemptions)
                    .values({ customerId: customer.id, couponId: coupon.id, orderId: otherOrder.id }),
            );
            expect(error.constraint).toBe("coupon_redemptions_order_customer_fk");
        });
    });

    describe("orders", () => {
        scenario("accepts a consistent pending order snapshot", async (tx) => {
            const order = await insert.order(tx, await insert.customer(tx));

            expect(order).toMatchObject({ status: "pending_payment", totalMinor: 11_399n, paidAt: null });
            expect(order.expiresAt.getTime() - order.createdAt.getTime()).toBe(10 * 60 * 1000);
        });

        scenario("rejects money, percentages and totals that break the row's identities", async (tx) => {
            const customer = await insert.customer(tx);
            const cases = [
                [{ shippingMinor: -1n, totalMinor: 10_899n }, "orders_amounts_check"],
                [{ netMinor: 9_001n, totalMinor: 11_400n }, "orders_net_check"],
                [{ vatMinor: 1_901n, totalMinor: 11_400n }, "orders_vat_check"],
                [{ totalMinor: 11_400n }, "orders_total_check"],
                [{ vatRateBps: 10_000 }, "orders_vat_rate_bps_check"],
                [{ vatRateBps: -1 }, "orders_vat_rate_bps_check"],
            ] as const;

            for (const [overrides, constraint] of cases) {
                const error = await rejection(tx, (sp) => sp.insert(orders).values(orderValues(customer, overrides)));
                expect(error.constraint, constraint).toBe(constraint);
            }
        });

        scenario("enforces the ten-minute deadline and lifecycle timestamps", async (tx) => {
            const customer = await insert.customer(tx);
            const createdAt = new Date("2026-01-01T12:00:00Z");
            const expiresAt = new Date("2026-01-01T12:10:00Z");
            const window = { createdAt, expiresAt };
            const reject = async (overrides: Partial<typeof orders.$inferInsert>) =>
                (await rejection(tx, (sp) => sp.insert(orders).values(orderValues(customer, overrides)))).constraint;

            expect(await reject({ createdAt, expiresAt: new Date("2026-01-01T12:11:00Z") })).toBe(
                "orders_expires_at_check",
            );
            expect(await reject({ ...window, status: "confirmed" })).toBe("orders_status_timestamps_check");
            expect(await reject({ ...window, status: "confirmed", paidAt: expiresAt })).toBe("orders_paid_at_check");
            expect(await reject({ ...window, status: "expired", expiredAt: new Date("2026-01-01T12:09:59Z") })).toBe(
                "orders_expired_at_check",
            );

            const confirmed = await insert.order(tx, customer, {
                ...window,
                status: "confirmed",
                paidAt: new Date("2026-01-01T12:09:59Z"),
            });
            const expired = await insert.order(tx, customer, { ...window, status: "expired", expiredAt: expiresAt });
            const refunded = await insert.order(tx, customer, {
                ...window,
                status: "refunded",
                paidAt: new Date("2026-01-01T12:05:00Z"),
                refundedAt: new Date("2026-02-01T09:00:00Z"),
            });
            expect([confirmed.status, expired.status, refunded.status]).toEqual(["confirmed", "expired", "refunded"]);
        });
    });

    describe("order items and discounts", () => {
        scenario("rejects a second line for the same product in one order", async (tx) => {
            const order = await insert.order(tx, await insert.customer(tx));
            const product = await insert.product(tx);
            await insert.orderItem(tx, order, product);

            const error = await rejection(tx, (sp) => sp.insert(orderItems).values(orderItemValues(order, product)));
            expect(error.constraint).toBe("order_items_order_id_product_id_key");
        });

        scenario("rejects quantities and line totals that break the row's identities", async (tx) => {
            const order = await insert.order(tx, await insert.customer(tx));
            const product = await insert.product(tx);
            const cases = [
                [
                    { quantity: 0, subtotalMinor: 0n, discountMinor: 0n, netMinor: 0n, vatMinor: 0n, totalMinor: 0n },
                    "order_items_quantity_check",
                ],
                [{ vatMinor: -1n, totalMinor: 8_999n }, "order_items_amounts_check"],
                [{ subtotalMinor: 10_001n, netMinor: 9_001n, totalMinor: 10_801n }, "order_items_subtotal_check"],
                [{ netMinor: 9_100n, totalMinor: 10_900n }, "order_items_net_check"],
                [{ totalMinor: 10_801n }, "order_items_total_check"],
            ] as const;

            for (const [overrides, constraint] of cases) {
                const error = await rejection(tx, (sp) =>
                    sp.insert(orderItems).values(orderItemValues(order, product, overrides)),
                );
                expect(error.constraint, constraint).toBe(constraint);
            }
        });

        scenario("rejects a line priced in a currency other than its order's", async (tx) => {
            const order = await insert.order(tx, await insert.customer(tx, { orderCurrency: "GBP" }));
            const product = await insert.product(tx);

            const error = await rejection(tx, (sp) =>
                sp
                    .insert(orderItems)
                    .values(orderItemValues(order, product, { currency: "EUR", sourceCurrency: "EUR" })),
            );
            expect(error.constraint).toBe("order_items_order_currency_fk");
        });

        scenario("requires complete conversion metadata exactly when the source currency differs", async (tx) => {
            const order = await insert.order(tx, await insert.customer(tx, { orderCurrency: "EUR" }));
            const conversion = {
                sourceCurrency: "GBP",
                sourceUnitPriceMinor: 4_310n,
                exchangeRate: "1.16009280742459396751",
                fxProvider: "simulated",
                fxObservedAt: new Date("2026-01-01T00:00:00Z"),
            } as const;

            const converted = await insert.orderItem(tx, order, await insert.product(tx), conversion);
            expect(converted.exchangeRate).toBe(conversion.exchangeRate);

            const product = await insert.product(tx);
            const cases: Partial<typeof orderItems.$inferInsert>[] = [
                { ...conversion, exchangeRate: null },
                { ...conversion, exchangeRate: "0" },
                { ...conversion, fxProvider: null },
                { exchangeRate: "1.1", fxProvider: "simulated", fxObservedAt: new Date() },
                { sourceUnitPriceMinor: 4_999n },
            ];
            for (const overrides of cases) {
                const error = await rejection(tx, (sp) =>
                    sp.insert(orderItems).values(orderItemValues(order, product, overrides)),
                );
                expect(error.constraint, String(overrides.exchangeRate)).toBe("order_items_conversion_check");
            }
        });

        scenario("records each coupon once per line, in distinct positions, with exact arithmetic", async (tx) => {
            const order = await insert.order(tx, await insert.customer(tx));
            const item = await insert.orderItem(tx, order, await insert.product(tx));
            const first = await insert.coupon(tx);
            const second = await insert.coupon(tx);
            const discount = (couponId: string, position: number, overrides = {}) => ({
                orderItemId: item.id,
                couponId,
                couponCode: "CODE",
                discountRateBps: 1_000,
                position,
                amountBeforeMinor: 10_000n,
                discountMinor: 1_000n,
                amountAfterMinor: 9_000n,
                ...overrides,
            });
            await tx.insert(orderItemDiscounts).values(discount(first.id, 1));

            const reject = async (values: ReturnType<typeof discount>) =>
                (await rejection(tx, (sp) => sp.insert(orderItemDiscounts).values(values))).constraint;

            expect(await reject(discount(first.id, 2))).toBe("order_item_discounts_order_item_id_coupon_id_key");
            expect(await reject(discount(second.id, 1))).toBe("order_item_discounts_order_item_id_position_key");
            expect(await reject(discount(second.id, 0))).toBe("order_item_discounts_position_check");
            expect(await reject(discount(second.id, 2, { discountRateBps: 10_000 }))).toBe(
                "order_item_discounts_discount_rate_bps_check",
            );
            expect(await reject(discount(second.id, 2, { amountAfterMinor: 9_001n }))).toBe(
                "order_item_discounts_amounts_check",
            );
        });
    });

    describe("payments", () => {
        scenario("accepts many failed attempts but only one successful payment per order", async (tx) => {
            const order = await insert.order(tx, await insert.customer(tx));
            await insert.payment(tx, order, "failed");
            await insert.payment(tx, order, "failed");
            await insert.payment(tx, order, "succeeded");

            const error = await rejection(tx, (sp) =>
                sp.insert(paymentAttempts).values(paymentValues(order, "succeeded")),
            );
            expect(error.constraint).toBe("payment_attempts_one_success_per_order_idx");
        });

        scenario("requires attempts to charge the order's persisted total and currency", async (tx) => {
            const order = await insert.order(tx, await insert.customer(tx));
            const reject = async (overrides: Partial<typeof paymentAttempts.$inferInsert>) =>
                (
                    await rejection(tx, (sp) =>
                        sp.insert(paymentAttempts).values(paymentValues(order, "failed", overrides)),
                    )
                ).constraint;

            expect(await reject({ amountMinor: order.totalMinor - 1n })).toBe("payment_attempts_order_amount_fk");
            expect(await reject({ currency: "EUR" })).toBe("payment_attempts_order_amount_fk");
        });
    });

    describe("refunds", () => {
        scenario("allows one active refund request per payment, only for successful payments", async (tx) => {
            const { order, payment } = await paidOrder(tx);
            await insert.refundRequest(tx, payment);

            const active = await rejection(tx, (sp) => insert.refundRequest(sp, payment));
            expect(active.constraint).toBe("refund_requests_one_active_per_payment_idx");

            const failed = await insert.payment(tx, order, "failed");
            const forFailed = await rejection(tx, (sp) => insert.refundRequest(sp, failed));
            expect(forFailed.constraint).toBe("refund_requests_succeeded_payment_fk");
        });

        scenario("accepts a new request after an earlier one failed, and keeps outcomes coherent", async (tx) => {
            const { payment } = await paidOrder(tx);
            await insert.refundRequest(tx, payment, {
                status: "failed",
                completedAt: new Date(Date.now() + 1_000),
                failureCode: "provider_unavailable",
            });

            const retry = await insert.refundRequest(tx, payment);
            expect(retry.status).toBe("pending");

            const incoherent = await rejection(tx, (sp) =>
                sp
                    .update(refundRequests)
                    .set({ status: "succeeded", failureCode: "x", completedAt: new Date(Date.now() + 1_000) })
                    .where(eq(refundRequests.id, retry.id)),
            );
            expect(incoherent.constraint).toBe("refund_requests_status_check");
        });

        scenario("allows one full-amount refund per payment", async (tx) => {
            const { payment } = await paidOrder(tx);
            const failedRequest = await insert.refundRequest(tx, payment, {
                status: "failed",
                completedAt: new Date(Date.now() + 1_000),
                failureCode: "provider_unavailable",
            });
            const request = await insert.refundRequest(tx, payment);
            const refund = (refundRequestId: string, overrides = {}) => ({
                refundRequestId,
                paymentAttemptId: payment.id,
                amountMinor: payment.amountMinor,
                currency: payment.currency,
                provider: "simulated",
                ...overrides,
            });

            const partial = await rejection(tx, (sp) =>
                sp.insert(refunds).values(refund(request.id, { amountMinor: payment.amountMinor - 1n })),
            );
            expect(partial.constraint).toBe("refunds_payment_amount_fk");

            await tx.insert(refunds).values(refund(request.id));

            const second = await rejection(tx, (sp) => sp.insert(refunds).values(refund(failedRequest.id)));
            expect(second.constraint).toBe("refunds_payment_attempt_id_key");
        });

        scenario("rejects a refund whose request belongs to another payment", async (tx) => {
            const first = await paidOrder(tx);
            const second = await paidOrder(tx);
            const request = await insert.refundRequest(tx, first.payment);

            const error = await rejection(tx, (sp) =>
                sp.insert(refunds).values({
                    refundRequestId: request.id,
                    paymentAttemptId: second.payment.id,
                    amountMinor: second.payment.amountMinor,
                    currency: second.payment.currency,
                    provider: "simulated",
                }),
            );
            expect(error.constraint).toBe("refunds_refund_request_payment_fk");
        });
    });

    describe("notifications", () => {
        scenario(
            "allows one notification per order and type, and one delivery receipt per notification",
            async (tx) => {
                const { order } = await paidOrder(tx);
                const notification = await insert.notification(tx, order);
                await insert.notification(tx, order, { type: "refund_confirmation" });

                const duplicate = await rejection(tx, (sp) => insert.notification(sp, order));
                expect(duplicate.constraint).toBe("notifications_order_id_type_key");

                const receipt = {
                    notificationId: notification.id,
                    providerReference: `sim-${uniqueSuffix()}`,
                    subject: "Your order",
                    htmlBody: "<p>Thanks</p>",
                    textBody: "Thanks",
                };
                await tx.insert(emailDeliveries).values(receipt);

                const second = await rejection(tx, (sp) =>
                    sp.insert(emailDeliveries).values({ ...receipt, providerReference: `sim-${uniqueSuffix()}` }),
                );
                expect(second.constraint).toBe("email_deliveries_notification_id_key");
            },
        );
    });

    describe("exchange rates", () => {
        scenario("stores one exact, positive GBP/EUR rate per provider", async (tx) => {
            const provider = `test-${uniqueSuffix()}`;
            const row = {
                baseCurrency: "GBP",
                quoteCurrency: "EUR",
                rate: "1.162745098039215686274509803921568627",
                provider,
                observedAt: new Date(),
                retrievedAt: new Date(),
            } as const;
            const [stored] = await tx.insert(exchangeRates).values(row).returning();
            expect(stored?.rate).toBe(row.rate);

            const reject = async (values: typeof exchangeRates.$inferInsert) =>
                (await rejection(tx, (sp) => sp.insert(exchangeRates).values(values))).constraint;

            expect(await reject(row)).toBe("exchange_rates_provider_pair_key");
            expect(await reject({ ...row, provider: `${provider}-zero`, rate: "0" })).toBe("exchange_rates_rate_check");
            expect(await reject({ ...row, provider: `${provider}-neg`, rate: "-1.1" })).toBe(
                "exchange_rates_rate_check",
            );
            expect(
                await reject({ ...row, provider: `${provider}-inverse`, baseCurrency: "EUR", quoteCurrency: "GBP" }),
            ).toBe("exchange_rates_pair_check");
        });
    });

    describe("idempotency keys", () => {
        scenario("scopes keys by operation and keeps completion coherent", async (tx) => {
            const key = `key-${uniqueSuffix()}`;
            await tx.insert(idempotencyKeys).values({ operation: "order.create", key, requestHash: "a" });
            await tx.insert(idempotencyKeys).values({ operation: "payment.attempt", key, requestHash: "b" });

            const reject = async (values: typeof idempotencyKeys.$inferInsert) =>
                (await rejection(tx, (sp) => sp.insert(idempotencyKeys).values(values))).constraint;

            expect(await reject({ operation: "order.create", key, requestHash: "c" })).toBe(
                "idempotency_keys_operation_key_key",
            );
            expect(
                await reject({ operation: "order.create", key: `${key}-2`, requestHash: "d", responseStatus: 201 }),
            ).toBe("idempotency_keys_completion_check");

            const [completed] = await tx
                .insert(idempotencyKeys)
                .values({
                    operation: "order.create",
                    key: `${key}-3`,
                    requestHash: "e",
                    responseStatus: 409,
                    responseBody: { code: "OUT_OF_STOCK" },
                    completedAt: new Date(),
                })
                .returning();
            expect(completed?.responseBody).toEqual({ code: "OUT_OF_STOCK" });
        });
    });

    describe("referential integrity", () => {
        scenario("rejects references to missing rows", async (tx) => {
            const customer = await insert.customer(tx);
            const order = await insert.order(tx, customer);
            const product = await insert.product(tx);
            const reject = async (operation: (sp: TX) => Promise<unknown>) =>
                (await rejection(tx, operation)).constraint;

            expect(
                await reject((sp) =>
                    sp.insert(orders).values(orderValues(customer, { customerId: "no-such-customer" })),
                ),
            ).toBe("orders_customer_id_customers_id_fkey");
            expect(
                await reject((sp) =>
                    sp.insert(orderItems).values(orderItemValues(order, product, { productId: "no-such-product" })),
                ),
            ).toBe("order_items_product_id_products_id_fkey");
            expect(
                await reject((sp) =>
                    sp.insert(paymentAttempts).values(paymentValues(order, "failed", { orderId: randomUUID() })),
                ),
            ).toBe("payment_attempts_order_amount_fk");
            expect(await reject((sp) => insert.notification(sp, { ...order, id: randomUUID() }))).toBe(
                "notifications_order_id_orders_id_fkey",
            );
        });

        scenario("restricts deleting rows that are still referenced", async (tx) => {
            const { customer, order } = await paidOrder(tx);
            const product = await insert.product(tx);
            await insert.orderItem(tx, order, product);
            const reject = async (operation: (sp: TX) => Promise<unknown>) =>
                (await rejection(tx, operation)).constraint;

            expect(await reject((sp) => sp.delete(customers).where(eq(customers.id, customer.id)))).toBe(
                "orders_customer_id_customers_id_fkey",
            );
            expect(await reject((sp) => sp.delete(products).where(eq(products.id, product.id)))).toBe(
                "order_items_product_id_products_id_fkey",
            );
            expect(await reject((sp) => sp.delete(orders).where(eq(orders.id, order.id)))).toMatch(
                /^(order_items_order_currency_fk|payment_attempts_order_amount_fk)$/u,
            );
        });
    });
});
