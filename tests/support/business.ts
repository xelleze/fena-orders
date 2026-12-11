import { randomUUID } from "node:crypto";
import type { TX } from "@orders/db";
import {
    coupons,
    customers,
    notifications,
    orderItems,
    orders,
    paymentAttempts,
    products,
    refundRequests,
} from "@orders/db/schema";

type Customer = typeof customers.$inferSelect;
type Product = typeof products.$inferSelect;
type Order = typeof orders.$inferSelect;
type PaymentAttempt = typeof paymentAttempts.$inferSelect;

const PAYMENT_WINDOW_MS = 10 * 60 * 1000;

export function uniqueSuffix() {
    return randomUUID().slice(0, 8);
}

export function customerValues(overrides: Partial<typeof customers.$inferInsert> = {}) {
    const id = `test-cus-${uniqueSuffix()}`;
    return {
        id,
        name: "Test Customer",
        email: `${id}@example.com`,
        deliveryCountry: "GB",
        orderCurrency: "GBP",
        ...overrides,
    } satisfies typeof customers.$inferInsert;
}

export function productValues(overrides: Partial<typeof products.$inferInsert> = {}) {
    return {
        id: `test-prd-${uniqueSuffix()}`,
        name: "Test Product",
        shortDescription: "A product created by a test.",
        category: "furniture",
        inStock: 10,
        allowSellingWhenOutOfStock: false,
        priceGbpMinor: 5_000n,
        priceEurMinor: 5_800n,
        ...overrides,
    } satisfies typeof products.$inferInsert;
}

function couponValues(overrides: Partial<typeof coupons.$inferInsert> = {}) {
    return {
        code: `TEST${uniqueSuffix().toUpperCase()}`,
        discountRateBps: 1_000,
        category: null,
        expired: false,
        ...overrides,
    } satisfies typeof coupons.$inferInsert;
}

export function orderValues(
    customer: Customer,
    overrides: Partial<typeof orders.$inferInsert> = {},
) {
    const createdAt = new Date(Math.floor(Date.now() / 1000) * 1000);
    return {
        customerId: customer.id,
        customerName: customer.name,
        customerEmail: customer.email,
        deliveryCountry: customer.deliveryCountry,
        currency: customer.orderCurrency,
        vatRateBps: 2_000,
        subtotalMinor: 10_000n,
        discountMinor: 1_000n,
        netMinor: 9_000n,
        productVatMinor: 1_800n,
        shippingMinor: 499n,
        shippingVatMinor: 100n,
        vatMinor: 1_900n,
        totalMinor: 11_399n,
        createdAt,
        expiresAt: new Date(createdAt.getTime() + PAYMENT_WINDOW_MS),
        ...overrides,
    } satisfies typeof orders.$inferInsert;
}

export function orderItemValues(
    order: Order,
    product: Product,
    overrides: Partial<typeof orderItems.$inferInsert> = {},
) {
    return {
        orderId: order.id,
        productId: product.id,
        productName: product.name,
        productCategory: product.category,
        quantity: 2,
        currency: order.currency,
        unitPriceMinor: 5_000n,
        sourceCurrency: order.currency,
        sourceUnitPriceMinor: 5_000n,
        subtotalMinor: 10_000n,
        discountMinor: 1_000n,
        netMinor: 9_000n,
        vatMinor: 1_800n,
        totalMinor: 10_800n,
        ...overrides,
    } satisfies typeof orderItems.$inferInsert;
}

export function paymentValues(
    order: Order,
    status: "succeeded" | "failed",
    overrides: Partial<typeof paymentAttempts.$inferInsert> = {},
) {
    return {
        orderId: order.id,
        status,
        amountMinor: order.totalMinor,
        currency: order.currency,
        provider: "simulated",
        failureCode: status === "failed" ? "card_declined" : null,
        ...overrides,
    } satisfies typeof paymentAttempts.$inferInsert;
}

async function first<T>(rows: Promise<T[]>) {
    const [row] = await rows;
    if (row === undefined) throw new Error("insert returned no row");
    return row;
}

export const insert = {
    customer: (tx: TX, overrides?: Partial<typeof customers.$inferInsert>) =>
        first(tx.insert(customers).values(customerValues(overrides)).returning()),
    product: (tx: TX, overrides?: Partial<typeof products.$inferInsert>) =>
        first(tx.insert(products).values(productValues(overrides)).returning()),
    coupon: (tx: TX, overrides?: Partial<typeof coupons.$inferInsert>) =>
        first(tx.insert(coupons).values(couponValues(overrides)).returning()),
    order: (tx: TX, customer: Customer, overrides?: Partial<typeof orders.$inferInsert>) =>
        first(tx.insert(orders).values(orderValues(customer, overrides)).returning()),
    orderItem: (
        tx: TX,
        order: Order,
        product: Product,
        overrides?: Partial<typeof orderItems.$inferInsert>,
    ) =>
        first(
            tx
                .insert(orderItems)
                .values(orderItemValues(order, product, overrides))
                .returning(),
        ),
    payment: (
        tx: TX,
        order: Order,
        status: "succeeded" | "failed",
        overrides?: Partial<typeof paymentAttempts.$inferInsert>,
    ) =>
        first(
            tx
                .insert(paymentAttempts)
                .values(paymentValues(order, status, overrides))
                .returning(),
        ),
    refundRequest: (
        tx: TX,
        payment: PaymentAttempt,
        overrides?: Partial<typeof refundRequests.$inferInsert>,
    ) =>
        first(
            tx
                .insert(refundRequests)
                .values({ paymentAttemptId: payment.id, ...overrides })
                .returning(),
        ),
    notification: (tx: TX, order: Order, overrides?: Partial<typeof notifications.$inferInsert>) =>
        first(
            tx
                .insert(notifications)
                .values({
                    orderId: order.id,
                    type: "order_confirmation",
                    recipientEmail: order.customerEmail,
                    ...overrides,
                })
                .returning(),
        ),
};

export async function paidOrder(tx: TX) {
    const customer = await insert.customer(tx);
    const order = await insert.order(tx, customer);
    const payment = await insert.payment(tx, order, "succeeded");
    return { customer, order, payment };
}

export type { Customer, Order, PaymentAttempt, Product };
