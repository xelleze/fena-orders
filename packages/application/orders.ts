import type { DB, TX } from "@orders/db";
import type { DbError } from "@orders/db/errors";
import {
    confirmPaidOrder,
    databaseClock,
    deductStock,
    findAppliedCouponIds,
    findCustomerRedemptions,
    findOrder,
    findOrderItemQuantities,
    insertOrder,
    insertPaymentAttempt,
    insertRedemptions,
    lockCustomer,
    lockOrder,
    lockProducts,
    type NewOrder,
} from "@orders/db/queries/orders";
import {
    consolidateItems,
    hasInsufficientStock,
    normalizeCouponCodes,
} from "@orders/domain/checkout-input";
import { normalizeEmail } from "@orders/domain/customer";
import type { CheckoutBreakdown } from "@orders/domain/checkout-pricing";
import { formatDecimal } from "@orders/domain/decimal";
import type { OrderStatus } from "@orders/domain/order";
import type { PaymentAttemptStatus } from "@orders/domain/payment";
import type { Currency, DeliveryCountry, ProductCategory } from "@orders/domain/reference";
import { NotFoundError, Result, type ResultValue } from "@orders/errors";
import { enqueue, orderExpirationQueue, type QueueClient } from "@orders/queue";
import {
    type CheckoutPreviewError,
    type CheckoutPreviewInput,
    type PricedCheckout,
    priceCheckout,
    type CheckoutDependencies,
} from "./checkout";
import { InsufficientStockError } from "./checkout-errors";
import { hashRequest } from "./idempotency";
import {
    CheckoutChangedError,
    CouponAlreadyRedeemedError,
    OrderExpiredError,
    OrderNotPayableError,
} from "./order-errors";
import { enqueueNotification } from "./notifications";
import type { PaymentProvider, SimulatedPaymentOutcome } from "./payments";

export type OrderDependencies = CheckoutDependencies & {
    queue: QueueClient;
    payments: PaymentProvider;
};

export type CreateOrderInput = CheckoutPreviewInput & { fingerprint: string };

export type OrderLineView = {
    productId: string;
    name: string;
    category: ProductCategory | null;
    quantity: number;
    unitPriceMinor: number;
    conversion: {
        sourceCurrency: Currency;
        sourceUnitPriceMinor: number;
        rate: string;
        provider: string;
        observedAt: string;
    } | null;
    subtotalMinor: number;
    discounts: {
        couponId: string;
        couponCode: string;
        couponCategory: ProductCategory | null;
        discountRateBps: number;
        position: number;
        amountBeforeMinor: number;
        discountMinor: number;
        amountAfterMinor: number;
    }[];
    discountMinor: number;
    netMinor: number;
    vatMinor: number;
    totalMinor: number;
};

export type PaymentAttemptView = {
    id: string;
    status: PaymentAttemptStatus;
    failureCode: string | null;
    attemptedAt: string;
};

export type OrderView = {
    id: string;
    /** `expired` as soon as the deadline passes, even before the worker records it. */
    status: OrderStatus;
    customer: { name: string };
    deliveryCountry: DeliveryCountry;
    currency: Currency;
    vatRateBps: number;
    createdAt: string;
    expiresAt: string;
    paidAt: string | null;
    expiredAt: string | null;
    lines: OrderLineView[];
    totals: {
        subtotalMinor: number;
        discountMinor: number;
        discountedSubtotalMinor: number;
        shippingMinor: number;
        shippingVatMinor: number;
        productVatMinor: number;
        vatMinor: number;
        totalMinor: number;
    };
    paymentAttempts: PaymentAttemptView[];
};

export type PaymentView = { paymentAttempt: PaymentAttemptView; order: OrderView };

const iso = (date: Date) => date.toISOString();
const isoOrNull = (date: Date | null) => (date === null ? null : date.toISOString());

export type FoundOrder = NonNullable<
    Extract<Awaited<ReturnType<typeof findOrder>>, { ok: true }>["value"]
>;

export async function getOrder(
    db: DB | TX,
    orderId: string,
): Promise<ResultValue<OrderView, NotFoundError | DbError>> {
    const found = await findOrder(db, orderId);
    if (!found.ok) return found;
    if (found.value === undefined) return Result.err(new NotFoundError());
    return Result.ok(toOrderView(found.value));
}

export function toOrderView({ order, items, discounts, attempts }: FoundOrder): OrderView {
    return {
        id: order.id,
        status: order.overdue ? "expired" : order.status,
        customer: { name: order.customerName },
        deliveryCountry: order.deliveryCountry,
        currency: order.currency,
        vatRateBps: order.vatRateBps,
        createdAt: iso(order.createdAt),
        expiresAt: iso(order.expiresAt),
        paidAt: isoOrNull(order.paidAt),
        expiredAt: isoOrNull(order.expiredAt),
        lines: items.map((item) => ({
            productId: item.productId,
            name: item.productName,
            category: item.productCategory,
            quantity: item.quantity,
            unitPriceMinor: Number(item.unitPriceMinor),
            conversion:
                item.exchangeRate === null || item.fxProvider === null || item.fxObservedAt === null
                    ? null
                    : {
                          sourceCurrency: item.sourceCurrency,
                          sourceUnitPriceMinor: Number(item.sourceUnitPriceMinor),
                          rate: item.exchangeRate,
                          provider: item.fxProvider,
                          observedAt: iso(item.fxObservedAt),
                      },
            subtotalMinor: Number(item.subtotalMinor),
            discounts: discounts
                .filter((discount) => discount.orderItemId === item.id)
                .map((discount) => ({
                    couponId: discount.couponId,
                    couponCode: discount.couponCode,
                    couponCategory: discount.couponCategory,
                    discountRateBps: discount.discountRateBps,
                    position: discount.position,
                    amountBeforeMinor: Number(discount.amountBeforeMinor),
                    discountMinor: Number(discount.discountMinor),
                    amountAfterMinor: Number(discount.amountAfterMinor),
                })),
            discountMinor: Number(item.discountMinor),
            netMinor: Number(item.netMinor),
            vatMinor: Number(item.vatMinor),
            totalMinor: Number(item.totalMinor),
        })),
        totals: {
            subtotalMinor: Number(order.subtotalMinor),
            discountMinor: Number(order.discountMinor),
            discountedSubtotalMinor: Number(order.netMinor),
            shippingMinor: Number(order.shippingMinor),
            shippingVatMinor: Number(order.shippingVatMinor),
            productVatMinor: Number(order.productVatMinor),
            vatMinor: Number(order.vatMinor),
            totalMinor: Number(order.totalMinor),
        },
        paymentAttempts: attempts.map((attempt) => ({
            id: attempt.id,
            status: attempt.status,
            failureCode: attempt.failureCode,
            attemptedAt: iso(attempt.attemptedAt),
        })),
    };
}

/**
 * Hashes what the order means rather than how it was spelled: the normalized email, consolidated
 * items and normalized coupon codes. Input that fails validation is hashed as sent.
 */
export function createOrderRequestHash(input: CreateOrderInput) {
    const items = consolidateItems(input.items);
    const couponCodes = normalizeCouponCodes(input.couponCodes ?? []);
    return hashRequest({
        email: normalizeEmail(input.email),
        items: items.ok ? items.items : input.items,
        couponCodes: couponCodes.ok ? couponCodes.codes : (input.couponCodes ?? []),
        fingerprint: input.fingerprint,
    });
}

export function payOrderRequestHash(input: PayOrderInput) {
    return hashRequest({ orderId: input.orderId, simulate: input.simulate });
}

/**
 * Prices the order exactly as the preview did and refuses it if the result differs from what the
 * customer confirmed. Runs outside any transaction, because it may call the FX provider.
 */
export async function prepareOrder(
    deps: CheckoutDependencies,
    input: CreateOrderInput,
): Promise<ResultValue<PricedCheckout, CheckoutPreviewError | CheckoutChangedError>> {
    const priced = await priceCheckout(deps, input);
    if (!priced.ok) return priced;
    if (priced.value.preview.fingerprint !== input.fingerprint) {
        return Result.err(new CheckoutChangedError());
    }
    return priced;
}

function toNewOrder(customer: PricedCheckout["customer"], breakdown: CheckoutBreakdown): NewOrder {
    const { totals } = breakdown;
    return {
        customerId: customer.id,
        customerName: customer.name,
        customerEmail: customer.email,
        deliveryCountry: breakdown.deliveryCountry,
        currency: breakdown.currency,
        vatRateBps: breakdown.vatRateBps,
        subtotalMinor: totals.subtotalMinor,
        discountMinor: totals.discountMinor,
        netMinor: totals.discountedSubtotalMinor,
        productVatMinor: totals.productVatMinor,
        shippingMinor: totals.shippingMinor,
        shippingVatMinor: totals.shippingVatMinor,
        vatMinor: totals.vatMinor,
        totalMinor: totals.totalMinor,
        items: breakdown.lines.map((line) => {
            const converted = line.price.kind === "converted" ? line.price : undefined;
            const row = {
                productId: line.productId,
                productName: line.name,
                productCategory: line.category,
                quantity: line.quantity,
                unitPriceMinor: line.price.unitPriceMinor,
                sourceCurrency: converted?.sourceCurrency ?? line.price.currency,
                sourceUnitPriceMinor: converted?.sourceUnitPriceMinor ?? line.price.unitPriceMinor,
                exchangeRate: converted ? formatDecimal(converted.exchangeRate.rate) : null,
                fxProvider: converted?.exchangeRate.provider ?? null,
                fxObservedAt: converted?.exchangeRate.observedAt ?? null,
                subtotalMinor: line.subtotalMinor,
                discountMinor: line.discountMinor,
                netMinor: line.netMinor,
                vatMinor: line.vatMinor,
                totalMinor: line.totalMinor,
            };
            return {
                row,
                discounts: line.discounts.map((discount) => ({
                    couponId: discount.couponId,
                    couponCode: discount.couponCode,
                    couponCategory: discount.couponCategory,
                    discountRateBps: discount.discountRateBps,
                    position: discount.position,
                    amountBeforeMinor: discount.amountBeforeMinor,
                    discountMinor: discount.discountMinor,
                    amountAfterMinor: discount.amountAfterMinor,
                })),
            };
        }),
    };
}

/** Persists the order snapshot and schedules its expiration in the same transaction. */
export async function placeOrder(
    { queue }: Pick<OrderDependencies, "queue">,
    tx: TX,
    priced: PricedCheckout,
): Promise<ResultValue<OrderView, NotFoundError | DbError>> {
    const inserted = await insertOrder(tx, toNewOrder(priced.customer, priced.breakdown));
    if (!inserted.ok) return inserted;
    const { id, expiresAt } = inserted.value;

    await enqueue(
        queue,
        tx,
        orderExpirationQueue,
        { orderId: id },
        {
            startAfter: expiresAt,
            singletonKey: id,
        },
    );
    return getOrder(tx, id);
}

export type PayOrderInput = { orderId: string; simulate: SimulatedPaymentOutcome };

export type PayOrderError =
    | NotFoundError
    | OrderNotPayableError
    | OrderExpiredError
    | InsufficientStockError
    | CouponAlreadyRedeemedError
    | DbError;

/**
 * Locks the order, then the customer, then the products in id order; expiration takes the same
 * order-then-customer path, so the two serialize without deadlocks. The deadline is judged by the
 * database clock once every lock is held, so a payment that waited past it is refused. Business
 * rejections record no payment attempt; a provider decline records a failed one and leaves the
 * order payable.
 */
export async function payOrder(
    { payments, queue }: Pick<OrderDependencies, "payments" | "queue">,
    tx: TX,
    input: PayOrderInput,
): Promise<ResultValue<PaymentView, PayOrderError>> {
    const locked = await lockOrder(tx, input.orderId);
    if (!locked.ok) return locked;
    const order = locked.value;
    if (order === undefined) return Result.err(new NotFoundError());
    if (order.status === "expired") return Result.err(new OrderExpiredError());
    if (order.status !== "pending_payment") return Result.err(new OrderNotPayableError());

    const customer = await lockCustomer(tx, order.customerId);
    if (!customer.ok) return customer;

    const items = await findOrderItemQuantities(tx, order.id);
    if (!items.ok) return items;
    const products = await lockProducts(
        tx,
        items.value.map((item) => item.productId),
    );
    if (!products.ok) return products;

    const clock = await databaseClock(tx);
    if (!clock.ok) return clock;
    const now = clock.value;
    if (now.getTime() >= order.expiresAt.getTime()) return Result.err(new OrderExpiredError());
    const productsById = new Map(products.value.map((product) => [product.id, product]));
    for (const item of items.value) {
        const product = productsById.get(item.productId);
        if (product === undefined || hasInsufficientStock(product, item.quantity)) {
            return Result.err(new InsufficientStockError());
        }
    }

    const coupons = await findAppliedCouponIds(tx, order.id);
    if (!coupons.ok) return coupons;
    const couponIds = coupons.value.map((coupon) => coupon.couponId);
    if (couponIds.length > 0) {
        const redeemed = await findCustomerRedemptions(tx, order.customerId, couponIds);
        if (!redeemed.ok) return redeemed;
        if (redeemed.value.length > 0) return Result.err(new CouponAlreadyRedeemedError());
    }

    const charge = payments.charge({
        orderId: order.id,
        amountMinor: order.totalMinor,
        currency: order.currency,
        simulate: input.simulate,
    });
    const attempt = await insertPaymentAttempt(tx, {
        orderId: order.id,
        status: charge.status,
        amountMinor: order.totalMinor,
        currency: order.currency,
        provider: payments.id,
        providerReference: charge.reference,
        failureCode: charge.status === "failed" ? charge.failureCode : null,
        attemptedAt: now,
    });
    if (!attempt.ok) return attempt;

    if (charge.status === "succeeded") {
        const deducted = await deductStock(tx, items.value);
        if (!deducted.ok) return deducted;
        if (couponIds.length > 0) {
            const redemptions = await insertRedemptions(
                tx,
                couponIds.map((couponId) => ({
                    customerId: order.customerId,
                    couponId,
                    orderId: order.id,
                    redeemedAt: now,
                })),
            );
            if (!redemptions.ok) return redemptions;
        }
        const confirmed = await confirmPaidOrder(tx, {
            id: order.id,
            customerId: order.customerId,
            customerEmail: order.customerEmail,
            paidAt: now,
        });
        if (!confirmed.ok) return confirmed;
        await enqueueNotification(queue, tx, confirmed.value);
    }

    const view = await getOrder(tx, order.id);
    if (!view.ok) return view;
    const paymentAttempt = view.value.paymentAttempts.find((entry) => entry.id === attempt.value);
    if (paymentAttempt === undefined) throw new Error("the recorded payment attempt is missing");
    return Result.ok({ paymentAttempt, order: view.value });
}
