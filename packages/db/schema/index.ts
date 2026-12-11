import { defineRelations } from "drizzle-orm";
import { coupons, customers, products } from "./catalog";
import { emailDeliveries, notifications } from "./notifications";
import { exchangeRates, idempotencyKeys } from "./operations";
import { couponRedemptions, orderItemDiscounts, orderItems, orders } from "./orders";
import { paymentAttempts, refundRequests, refunds } from "./payments";

export { pgTable } from "./columns";
export * from "./enums";
export {
    couponRedemptions,
    coupons,
    customers,
    emailDeliveries,
    exchangeRates,
    idempotencyKeys,
    notifications,
    orderItemDiscounts,
    orderItems,
    orders,
    paymentAttempts,
    products,
    refundRequests,
    refunds,
};

export const relations = defineRelations(
    {
        couponRedemptions,
        coupons,
        customers,
        emailDeliveries,
        exchangeRates,
        idempotencyKeys,
        notifications,
        orderItemDiscounts,
        orderItems,
        orders,
        paymentAttempts,
        products,
        refundRequests,
        refunds,
    },
    (r) => ({
        customers: {
            orders: r.many.orders(),
            couponRedemptions: r.many.couponRedemptions(),
        },
        orders: {
            customer: r.one.customers({
                from: r.orders.customerId,
                to: r.customers.id,
                optional: false,
            }),
            items: r.many.orderItems(),
            paymentAttempts: r.many.paymentAttempts(),
            couponRedemptions: r.many.couponRedemptions(),
            notifications: r.many.notifications(),
        },
        orderItems: {
            order: r.one.orders({ from: r.orderItems.orderId, to: r.orders.id, optional: false }),
            product: r.one.products({
                from: r.orderItems.productId,
                to: r.products.id,
                optional: false,
            }),
            discounts: r.many.orderItemDiscounts(),
        },
        orderItemDiscounts: {
            orderItem: r.one.orderItems({
                from: r.orderItemDiscounts.orderItemId,
                to: r.orderItems.id,
                optional: false,
            }),
            coupon: r.one.coupons({
                from: r.orderItemDiscounts.couponId,
                to: r.coupons.id,
                optional: false,
            }),
        },
        couponRedemptions: {
            customer: r.one.customers({
                from: r.couponRedemptions.customerId,
                to: r.customers.id,
                optional: false,
            }),
            coupon: r.one.coupons({
                from: r.couponRedemptions.couponId,
                to: r.coupons.id,
                optional: false,
            }),
            order: r.one.orders({
                from: r.couponRedemptions.orderId,
                to: r.orders.id,
                optional: false,
            }),
        },
        paymentAttempts: {
            order: r.one.orders({
                from: r.paymentAttempts.orderId,
                to: r.orders.id,
                optional: false,
            }),
            refundRequests: r.many.refundRequests(),
            refund: r.one.refunds({ from: r.paymentAttempts.id, to: r.refunds.paymentAttemptId }),
        },
        refundRequests: {
            paymentAttempt: r.one.paymentAttempts({
                from: r.refundRequests.paymentAttemptId,
                to: r.paymentAttempts.id,
                optional: false,
            }),
            refund: r.one.refunds({ from: r.refundRequests.id, to: r.refunds.refundRequestId }),
        },
        notifications: {
            order: r.one.orders({
                from: r.notifications.orderId,
                to: r.orders.id,
                optional: false,
            }),
            emailDelivery: r.one.emailDeliveries({
                from: r.notifications.id,
                to: r.emailDeliveries.notificationId,
            }),
        },
    }),
);
