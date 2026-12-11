import { ORDER_REFERENCE_PATTERN, type OrderStatus } from "@orders/domain/order";
import {
    type PaymentAttemptStatus,
    REFUND_WINDOW_DAYS,
    type RefundRequestStatus,
} from "@orders/domain/payment";
import type { Currency, DeliveryCountry, ProductCategory } from "@orders/domain/reference";
import { Result } from "@orders/errors";
import { and, asc, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { dbQuery } from "../errors";
import type { DB, TX } from "../index";
import { insertNotification } from "./notifications";
import {
    couponRedemptions,
    customers,
    orderItemDiscounts,
    orderItems,
    orders,
    paymentAttempts,
    products,
} from "../schema";

type Executor = DB | TX;

export type NewOrderDiscount = {
    couponId: string;
    couponCode: string;
    couponCategory: ProductCategory | null;
    discountRateBps: number;
    position: number;
    amountBeforeMinor: bigint;
    discountMinor: bigint;
    amountAfterMinor: bigint;
};

export type NewOrderItem = {
    productId: string;
    productName: string;
    productCategory: ProductCategory | null;
    quantity: number;
    unitPriceMinor: bigint;
    sourceCurrency: Currency;
    sourceUnitPriceMinor: bigint;
    exchangeRate: string | null;
    fxProvider: string | null;
    fxObservedAt: Date | null;
    subtotalMinor: bigint;
    discountMinor: bigint;
    netMinor: bigint;
    vatMinor: bigint;
    totalMinor: bigint;
};

export type NewOrder = {
    customerId: string;
    customerName: string;
    customerEmail: string;
    deliveryCountry: DeliveryCountry;
    currency: Currency;
    vatRateBps: number;
    subtotalMinor: bigint;
    discountMinor: bigint;
    netMinor: bigint;
    productVatMinor: bigint;
    shippingMinor: bigint;
    shippingVatMinor: bigint;
    vatMinor: bigint;
    totalMinor: bigint;
    items: readonly { row: NewOrderItem; discounts: readonly NewOrderDiscount[] }[];
};

/** The deadline is set from the database clock, the same one that later decides payment and expiry. */
export async function insertOrder(tx: TX, order: NewOrder) {
    const { items, ...header } = order;
    const inserted = await dbQuery(
        tx
            .insert(orders)
            .values({ ...header, expiresAt: sql`now() + interval '10 minutes'` })
            .returning({ id: orders.id, expiresAt: orders.expiresAt }),
    );
    if (!inserted.ok) return inserted;
    const [row] = inserted.value;
    if (row === undefined) throw new Error("order insert returned no row");

    const insertedItems = await dbQuery(
        tx
            .insert(orderItems)
            .values(
                items.map((item) =>
                    Object.assign({ orderId: row.id, currency: order.currency }, item.row),
                ),
            )
            .returning({ id: orderItems.id, productId: orderItems.productId }),
    );
    if (!insertedItems.ok) return insertedItems;
    const itemIds = new Map(insertedItems.value.map((item) => [item.productId, item.id]));

    const discounts = items.flatMap((item) => {
        const orderItemId = itemIds.get(item.row.productId);
        if (orderItemId === undefined) throw new Error("order item insert returned no row");
        return item.discounts.map((discount) => Object.assign({ orderItemId }, discount));
    });
    if (discounts.length > 0) {
        const insertedDiscounts = await dbQuery(tx.insert(orderItemDiscounts).values(discounts));
        if (!insertedDiscounts.ok) return insertedDiscounts;
    }
    return Result.ok(row);
}

export async function lockOrder(tx: TX, orderId: string) {
    const locked = await dbQuery(
        tx
            .select({
                id: orders.id,
                customerId: orders.customerId,
                customerEmail: orders.customerEmail,
                status: orders.status,
                currency: orders.currency,
                totalMinor: orders.totalMinor,
                expiresAt: orders.expiresAt,
                paidAt: orders.paidAt,
            })
            .from(orders)
            .where(eq(orders.id, orderId))
            .for("update"),
    );
    return locked.ok ? Result.ok(locked.value[0]) : locked;
}

/** `clock_timestamp()` is the time of the call, unlike `now()`, which is fixed when the transaction starts. */
export async function databaseClock(tx: TX) {
    const clock = await dbQuery(
        tx.execute<{ now: Date | string }>(sql`SELECT clock_timestamp() AS now`),
    );
    if (!clock.ok) return clock;
    const now = clock.value.rows[0]?.now;
    if (now === undefined) throw new Error("clock_timestamp() returned no row");
    return Result.ok(new Date(now));
}

export function lockCustomer(tx: TX, customerId: string) {
    return dbQuery(
        tx
            .select({ id: customers.id })
            .from(customers)
            .where(eq(customers.id, customerId))
            .for("update"),
    );
}

export function findOrderItemQuantities(tx: TX, orderId: string) {
    return dbQuery(
        tx
            .select({ productId: orderItems.productId, quantity: orderItems.quantity })
            .from(orderItems)
            .where(eq(orderItems.orderId, orderId))
            .orderBy(asc(orderItems.productId)),
    );
}

/** Locked in product-id order, so concurrent payments always wait for each other in the same order. */
export function lockProducts(tx: TX, productIds: readonly string[]) {
    return dbQuery(
        tx
            .select({
                id: products.id,
                inStock: products.inStock,
                allowSellingWhenOutOfStock: products.allowSellingWhenOutOfStock,
            })
            .from(products)
            .where(inArray(products.id, [...productIds]))
            .orderBy(asc(products.id))
            .for("update"),
    );
}

export function deductStock(tx: TX, items: readonly { productId: string; quantity: number }[]) {
    const quantities = sql.join(
        items.map((item) => sql`(${item.productId}, ${item.quantity}::int)`),
        sql`, `,
    );
    return dbQuery(
        tx.execute(sql`
            UPDATE products SET in_stock = in_stock - sold.quantity, updated_at = now()
            FROM (VALUES ${quantities}) AS sold (id, quantity)
            WHERE products.id = sold.id
        `),
    );
}

export function findAppliedCouponIds(tx: TX, orderId: string) {
    return dbQuery(
        tx
            .selectDistinct({ couponId: orderItemDiscounts.couponId })
            .from(orderItemDiscounts)
            .innerJoin(orderItems, eq(orderItems.id, orderItemDiscounts.orderItemId))
            .where(eq(orderItems.orderId, orderId))
            .orderBy(asc(orderItemDiscounts.couponId)),
    );
}

export function findCustomerRedemptions(tx: TX, customerId: string, couponIds: readonly string[]) {
    return dbQuery(
        tx
            .select({ couponId: couponRedemptions.couponId })
            .from(couponRedemptions)
            .where(
                and(
                    eq(couponRedemptions.customerId, customerId),
                    inArray(couponRedemptions.couponId, [...couponIds]),
                ),
            ),
    );
}

export function insertRedemptions(
    tx: TX,
    redemptions: { customerId: string; couponId: string; orderId: string; redeemedAt: Date }[],
) {
    return dbQuery(tx.insert(couponRedemptions).values(redemptions));
}

export async function insertPaymentAttempt(
    tx: TX,
    attempt: {
        orderId: string;
        status: PaymentAttemptStatus;
        amountMinor: bigint;
        currency: Currency;
        provider: string;
        providerReference: string | null;
        failureCode: string | null;
        attemptedAt: Date;
    },
) {
    const inserted = await dbQuery(
        tx.insert(paymentAttempts).values(attempt).returning({ id: paymentAttempts.id }),
    );
    if (!inserted.ok) return inserted;
    const id = inserted.value[0]?.id;
    if (id === undefined) throw new Error("payment attempt insert returned no row");
    return Result.ok(id);
}

export async function confirmPaidOrder(
    tx: TX,
    order: { id: string; customerId: string; customerEmail: string; paidAt: Date },
) {
    const confirmed = await dbQuery(
        tx
            .update(orders)
            .set({ status: "confirmed", paidAt: order.paidAt })
            .where(and(eq(orders.id, order.id), eq(orders.status, "pending_payment"))),
    );
    if (!confirmed.ok) return confirmed;

    const counted = await dbQuery(
        tx
            .update(customers)
            .set({ completedOrdersCount: sql`${customers.completedOrdersCount} + 1` })
            .where(eq(customers.id, order.customerId)),
    );
    if (!counted.ok) return counted;

    return insertNotification(tx, {
        orderId: order.id,
        type: "order_confirmation",
        recipientEmail: order.customerEmail,
    });
}

/**
 * Expires every pending order whose deadline has passed (or only `orderId`), and counts each as
 * abandoned once. Rows another transaction holds, such as an order being paid, are skipped; that
 * transaction decides them.
 */
export async function expireDueOrders(db: Executor, options: { orderId?: string; limit: number }) {
    const onlyOrder = options.orderId === undefined ? sql`` : sql`AND id = ${options.orderId}`;
    const result = await dbQuery(
        db.execute<{ id: string }>(sql`
            WITH due AS (
                SELECT id, customer_id FROM orders
                WHERE status = 'pending_payment' AND expires_at <= clock_timestamp() ${onlyOrder}
                ORDER BY expires_at, id
                LIMIT ${options.limit}
                FOR UPDATE SKIP LOCKED
            ),
            expired AS (
                UPDATE orders SET status = 'expired', expired_at = clock_timestamp(), updated_at = now()
                FROM due
                WHERE orders.id = due.id AND orders.status = 'pending_payment'
                RETURNING orders.id, orders.customer_id
            ),
            counted AS (
                UPDATE customers
                SET abandoned_orders_count = abandoned_orders_count + abandoned.count, updated_at = now()
                FROM (SELECT customer_id, count(*)::int AS count FROM expired GROUP BY customer_id) AS abandoned
                WHERE customers.id = abandoned.customer_id
            )
            SELECT id FROM expired ORDER BY id
        `),
    );
    return result.ok ? Result.ok(result.value.rows.map((row) => row.id)) : result;
}

export type OrderRecord = {
    id: string;
    customerId: string;
    status: OrderStatus;
    overdue: boolean;
    customerName: string;
    customerEmail: string;
    completedOrdersCount: number;
    abandonedOrdersCount: number;
    deliveryCountry: DeliveryCountry;
    currency: Currency;
    vatRateBps: number;
    subtotalMinor: bigint;
    discountMinor: bigint;
    netMinor: bigint;
    productVatMinor: bigint;
    shippingMinor: bigint;
    shippingVatMinor: bigint;
    vatMinor: bigint;
    totalMinor: bigint;
    createdAt: Date;
    expiresAt: Date;
    paidAt: Date | null;
    expiredAt: Date | null;
    refundedAt: Date | null;
    refundableUntil: Date | null;
    refundWindowOpen: boolean;
    readAt: Date;
};

const overdue = sql<boolean>`(${orders.status} = 'pending_payment' AND ${orders.expiresAt} <= now())`;
const refundableUntil = sql`${orders.paidAt} + make_interval(days => ${REFUND_WINDOW_DAYS})`;

export async function findOrder(db: Executor, orderId: string) {
    const found = await dbQuery(
        db
            .select({
                id: orders.id,
                customerId: orders.customerId,
                status: orders.status,
                overdue,
                customerName: orders.customerName,
                customerEmail: orders.customerEmail,
                completedOrdersCount: customers.completedOrdersCount,
                abandonedOrdersCount: customers.abandonedOrdersCount,
                deliveryCountry: orders.deliveryCountry,
                currency: orders.currency,
                vatRateBps: orders.vatRateBps,
                subtotalMinor: orders.subtotalMinor,
                discountMinor: orders.discountMinor,
                netMinor: orders.netMinor,
                productVatMinor: orders.productVatMinor,
                shippingMinor: orders.shippingMinor,
                shippingVatMinor: orders.shippingVatMinor,
                vatMinor: orders.vatMinor,
                totalMinor: orders.totalMinor,
                createdAt: orders.createdAt,
                expiresAt: orders.expiresAt,
                paidAt: orders.paidAt,
                expiredAt: orders.expiredAt,
                refundedAt: orders.refundedAt,
                refundableUntil: refundableUntil.mapWith(orders.paidAt),
                refundWindowOpen: sql<boolean>`coalesce(${refundableUntil} >= now(), false)`,
                readAt: sql`now()`.mapWith(orders.createdAt),
            })
            .from(orders)
            .innerJoin(customers, eq(customers.id, orders.customerId))
            .where(eq(orders.id, orderId)),
    );
    if (!found.ok) return found;
    const order: OrderRecord | undefined = found.value[0];
    if (order === undefined) return Result.ok(order);

    const items = await dbQuery(
        db
            .select()
            .from(orderItems)
            .where(eq(orderItems.orderId, orderId))
            .orderBy(asc(orderItems.productId)),
    );
    if (!items.ok) return items;
    const discounts = await dbQuery(
        db
            .select({
                orderItemId: orderItemDiscounts.orderItemId,
                couponId: orderItemDiscounts.couponId,
                couponCode: orderItemDiscounts.couponCode,
                couponCategory: orderItemDiscounts.couponCategory,
                discountRateBps: orderItemDiscounts.discountRateBps,
                position: orderItemDiscounts.position,
                amountBeforeMinor: orderItemDiscounts.amountBeforeMinor,
                discountMinor: orderItemDiscounts.discountMinor,
                amountAfterMinor: orderItemDiscounts.amountAfterMinor,
            })
            .from(orderItemDiscounts)
            .innerJoin(orderItems, eq(orderItems.id, orderItemDiscounts.orderItemId))
            .where(eq(orderItems.orderId, orderId))
            .orderBy(asc(orderItemDiscounts.position)),
    );
    if (!discounts.ok) return discounts;
    const attempts = await dbQuery(
        db
            .select({
                id: paymentAttempts.id,
                status: paymentAttempts.status,
                failureCode: paymentAttempts.failureCode,
                attemptedAt: paymentAttempts.attemptedAt,
            })
            .from(paymentAttempts)
            .where(eq(paymentAttempts.orderId, orderId))
            .orderBy(asc(paymentAttempts.attemptedAt), asc(paymentAttempts.id)),
    );
    if (!attempts.ok) return attempts;

    return Result.ok({
        order,
        items: items.value,
        discounts: discounts.value,
        attempts: attempts.value,
    });
}

export type OrderListFilter = {
    status?: OrderStatus | undefined;
    search?: string | undefined;
    afterId?: string | undefined;
    limit: number;
};

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;

function statusCondition(status: OrderStatus) {
    if (status === "expired") return sql`(${orders.status} = 'expired' OR ${overdue})`;
    if (status === "pending_payment")
        return sql`(${orders.status} = 'pending_payment' AND NOT ${overdue})`;
    return eq(orders.status, status);
}

function searchCondition(search: string) {
    const pattern = `%${search.replaceAll(/[\\%_]/gu, (match) => `\\${match}`)}%`;
    const text = sql`(${orders.customerEmail} ILIKE ${pattern} OR ${orders.customerName} ILIKE ${pattern})`;
    if (UUID.test(search)) return sql`(${orders.id} = ${search.toLowerCase()}::uuid OR ${text})`;
    if (ORDER_REFERENCE_PATTERN.test(search)) {
        return sql`(right(${orders.id}::text, 8) = ${search.toLowerCase()} OR ${text})`;
    }
    return text;
}

/** Newest first: UUIDv7 ids sort by creation time, so the last id is the cursor. */
export function listOrderPage(db: Executor, filter: OrderListFilter) {
    const latestRefund = sql<RefundRequestStatus | null>`(
        SELECT refund_requests.status FROM refund_requests
        JOIN payment_attempts ON payment_attempts.id = refund_requests.payment_attempt_id
        WHERE payment_attempts.order_id = orders.id
        ORDER BY refund_requests.requested_at DESC, refund_requests.id DESC
        LIMIT 1
    )`;
    return dbQuery(
        db
            .select({
                id: orders.id,
                status: orders.status,
                overdue,
                customerName: orders.customerName,
                customerEmail: orders.customerEmail,
                currency: orders.currency,
                totalMinor: orders.totalMinor,
                createdAt: orders.createdAt,
                paidAt: orders.paidAt,
                refundStatus: latestRefund,
            })
            .from(orders)
            .where(
                and(
                    filter.status === undefined ? undefined : statusCondition(filter.status),
                    filter.search === undefined ? undefined : searchCondition(filter.search),
                    filter.afterId === undefined ? undefined : lt(orders.id, filter.afterId),
                ),
            )
            .orderBy(desc(orders.id))
            .limit(filter.limit + 1),
    );
}
