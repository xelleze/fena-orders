import { sql } from "drizzle-orm";
import {
    check,
    foreignKey,
    index,
    integer,
    numeric,
    text,
    unique,
    uuid,
} from "drizzle-orm/pg-core";
import { coupons, customers, products } from "./catalog";
import { createdAt, minorUnits, pgTable, timestamptz, updatedAt, uuidV7 } from "./columns";
import { currency, deliveryCountry, orderStatus, productCategory } from "./enums";

export const orders = pgTable(
    "orders",
    {
        id: uuidV7().primaryKey(),
        customerId: text()
            .notNull()
            .references(() => customers.id, { onDelete: "restrict" }),
        status: orderStatus().notNull().default("pending_payment"),
        customerName: text().notNull(),
        customerEmail: text().notNull(),
        deliveryCountry: deliveryCountry().notNull(),
        currency: currency().notNull(),
        vatRateBps: integer().notNull(),
        subtotalMinor: minorUnits().notNull(),
        discountMinor: minorUnits().notNull(),
        netMinor: minorUnits().notNull(),
        productVatMinor: minorUnits().notNull(),
        shippingMinor: minorUnits().notNull(),
        shippingVatMinor: minorUnits().notNull(),
        vatMinor: minorUnits().notNull(),
        totalMinor: minorUnits().notNull(),
        createdAt: createdAt(),
        expiresAt: timestamptz().notNull(),
        paidAt: timestamptz(),
        expiredAt: timestamptz(),
        refundedAt: timestamptz(),
        updatedAt: updatedAt(),
    },
    (t) => [
        unique("orders_id_customer_id_key").on(t.id, t.customerId),
        unique("orders_id_currency_key").on(t.id, t.currency),
        unique("orders_id_currency_total_minor_key").on(t.id, t.currency, t.totalMinor),
        index("orders_customer_id_created_at_idx").on(t.customerId, t.createdAt, t.id),
        index("orders_created_at_id_idx").on(t.createdAt, t.id),
        index("orders_pending_expiration_idx")
            .on(t.expiresAt, t.id)
            .where(sql`${t.status} = 'pending_payment'`),
        check("orders_customer_email_check", sql`${t.customerEmail} <> ''`),
        check("orders_vat_rate_bps_check", sql`${t.vatRateBps} >= 0 AND ${t.vatRateBps} < 10000`),
        check(
            "orders_amounts_check",
            sql`${t.subtotalMinor} >= 0 AND ${t.discountMinor} >= 0 AND ${t.netMinor} >= 0
                AND ${t.productVatMinor} >= 0 AND ${t.shippingMinor} >= 0 AND ${t.shippingVatMinor} >= 0
                AND ${t.vatMinor} >= 0 AND ${t.totalMinor} >= 0`,
        ),
        check("orders_discount_check", sql`${t.discountMinor} <= ${t.subtotalMinor}`),
        check("orders_net_check", sql`${t.netMinor} = ${t.subtotalMinor} - ${t.discountMinor}`),
        check(
            "orders_vat_check",
            sql`${t.vatMinor} = ${t.productVatMinor} + ${t.shippingVatMinor}`,
        ),
        check(
            "orders_total_check",
            sql`${t.totalMinor} = ${t.netMinor} + ${t.shippingMinor} + ${t.vatMinor}`,
        ),
        check(
            "orders_expires_at_check",
            sql`${t.expiresAt} = ${t.createdAt} + interval '10 minutes'`,
        ),
        check(
            "orders_status_timestamps_check",
            sql`CASE ${t.status}
                WHEN 'pending_payment' THEN ${t.paidAt} IS NULL AND ${t.expiredAt} IS NULL AND ${t.refundedAt} IS NULL
                WHEN 'confirmed' THEN ${t.paidAt} IS NOT NULL AND ${t.expiredAt} IS NULL AND ${t.refundedAt} IS NULL
                WHEN 'expired' THEN ${t.paidAt} IS NULL AND ${t.expiredAt} IS NOT NULL AND ${t.refundedAt} IS NULL
                WHEN 'refunded' THEN ${t.paidAt} IS NOT NULL AND ${t.expiredAt} IS NULL AND ${t.refundedAt} IS NOT NULL
            END`,
        ),
        check(
            "orders_paid_at_check",
            sql`${t.paidAt} IS NULL OR (${t.paidAt} >= ${t.createdAt} AND ${t.paidAt} < ${t.expiresAt})`,
        ),
        check(
            "orders_expired_at_check",
            sql`${t.expiredAt} IS NULL OR ${t.expiredAt} >= ${t.expiresAt}`,
        ),
        check(
            "orders_refunded_at_check",
            sql`${t.refundedAt} IS NULL OR ${t.refundedAt} >= ${t.paidAt}`,
        ),
    ],
);

export const orderItems = pgTable(
    "order_items",
    {
        id: uuidV7().primaryKey(),
        orderId: uuid().notNull(),
        productId: text()
            .notNull()
            .references(() => products.id, { onDelete: "restrict" }),
        productName: text().notNull(),
        productCategory: productCategory(),
        quantity: integer().notNull(),
        currency: currency().notNull(),
        unitPriceMinor: minorUnits().notNull(),
        sourceCurrency: currency().notNull(),
        sourceUnitPriceMinor: minorUnits().notNull(),
        exchangeRate: numeric(),
        fxProvider: text(),
        fxObservedAt: timestamptz(),
        subtotalMinor: minorUnits().notNull(),
        discountMinor: minorUnits().notNull(),
        netMinor: minorUnits().notNull(),
        vatMinor: minorUnits().notNull(),
        totalMinor: minorUnits().notNull(),
        createdAt: createdAt(),
    },
    (t) => [
        foreignKey({
            name: "order_items_order_currency_fk",
            columns: [t.orderId, t.currency],
            foreignColumns: [orders.id, orders.currency],
        }).onDelete("restrict"),
        unique("order_items_order_id_product_id_key").on(t.orderId, t.productId),
        check("order_items_quantity_check", sql`${t.quantity} > 0`),
        check(
            "order_items_amounts_check",
            sql`${t.unitPriceMinor} >= 0 AND ${t.sourceUnitPriceMinor} >= 0 AND ${t.subtotalMinor} >= 0
                AND ${t.discountMinor} >= 0 AND ${t.netMinor} >= 0 AND ${t.vatMinor} >= 0 AND ${t.totalMinor} >= 0`,
        ),
        check(
            "order_items_subtotal_check",
            sql`${t.subtotalMinor} = ${t.unitPriceMinor} * ${t.quantity}`,
        ),
        check("order_items_discount_check", sql`${t.discountMinor} <= ${t.subtotalMinor}`),
        check(
            "order_items_net_check",
            sql`${t.netMinor} = ${t.subtotalMinor} - ${t.discountMinor}`,
        ),
        check("order_items_total_check", sql`${t.totalMinor} = ${t.netMinor} + ${t.vatMinor}`),
        check(
            "order_items_conversion_check",
            sql`(${t.sourceCurrency} = ${t.currency}
                    AND ${t.exchangeRate} IS NULL AND ${t.fxProvider} IS NULL AND ${t.fxObservedAt} IS NULL
                    AND ${t.unitPriceMinor} = ${t.sourceUnitPriceMinor})
                OR (${t.sourceCurrency} <> ${t.currency}
                    AND ${t.exchangeRate} IS NOT NULL AND ${t.exchangeRate} > 0 AND ${t.fxProvider} IS NOT NULL AND ${t.fxObservedAt} IS NOT NULL)`,
        ),
    ],
);

export const orderItemDiscounts = pgTable(
    "order_item_discounts",
    {
        id: uuidV7().primaryKey(),
        orderItemId: uuid()
            .notNull()
            .references(() => orderItems.id, { onDelete: "restrict" }),
        couponId: uuid()
            .notNull()
            .references(() => coupons.id, { onDelete: "restrict" }),
        couponCode: text().notNull(),
        couponCategory: productCategory(),
        discountRateBps: integer().notNull(),
        position: integer().notNull(),
        amountBeforeMinor: minorUnits().notNull(),
        discountMinor: minorUnits().notNull(),
        amountAfterMinor: minorUnits().notNull(),
        createdAt: createdAt(),
    },
    (t) => [
        unique("order_item_discounts_order_item_id_coupon_id_key").on(t.orderItemId, t.couponId),
        unique("order_item_discounts_order_item_id_position_key").on(t.orderItemId, t.position),
        index("order_item_discounts_coupon_id_idx").on(t.couponId),
        check("order_item_discounts_position_check", sql`${t.position} >= 1`),
        check(
            "order_item_discounts_discount_rate_bps_check",
            sql`${t.discountRateBps} > 0 AND ${t.discountRateBps} < 10000`,
        ),
        check(
            "order_item_discounts_amounts_check",
            sql`${t.amountBeforeMinor} >= 0 AND ${t.discountMinor} >= 0 AND ${t.amountAfterMinor} >= 0
                AND ${t.amountAfterMinor} = ${t.amountBeforeMinor} - ${t.discountMinor}`,
        ),
    ],
);

export const couponRedemptions = pgTable(
    "coupon_redemptions",
    {
        id: uuidV7().primaryKey(),
        customerId: text()
            .notNull()
            .references(() => customers.id, { onDelete: "restrict" }),
        couponId: uuid()
            .notNull()
            .references(() => coupons.id, { onDelete: "restrict" }),
        orderId: uuid().notNull(),
        redeemedAt: timestamptz().notNull().defaultNow(),
    },
    (t) => [
        foreignKey({
            name: "coupon_redemptions_order_customer_fk",
            columns: [t.orderId, t.customerId],
            foreignColumns: [orders.id, orders.customerId],
        }).onDelete("restrict"),
        unique("coupon_redemptions_customer_id_coupon_id_key").on(t.customerId, t.couponId),
        index("coupon_redemptions_order_id_idx").on(t.orderId),
    ],
);
