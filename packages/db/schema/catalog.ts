import { type SQL, sql } from "drizzle-orm";
import { boolean, check, index, integer, text, unique } from "drizzle-orm/pg-core";
import { createdAt, minorUnits, pgTable, updatedAt, uuidV7 } from "./columns";
import { currency, deliveryCountry, productCategory } from "./enums";

export const customers = pgTable(
    "customers",
    {
        id: text().primaryKey(),
        name: text().notNull(),
        email: text().notNull(),
        emailNormalized: text()
            .notNull()
            .generatedAlwaysAs((): SQL => sql`lower(${customers.email})`),
        deliveryCountry: deliveryCountry().notNull(),
        orderCurrency: currency().notNull(),
        completedOrdersCount: integer().notNull().default(0),
        abandonedOrdersCount: integer().notNull().default(0),
        createdAt: createdAt(),
        updatedAt: updatedAt(),
    },
    (t) => [
        unique("customers_email_normalized_key").on(t.emailNormalized),
        check("customers_id_check", sql`btrim(${t.id}) <> ''`),
        check("customers_email_check", sql`${t.email} <> '' AND ${t.email} = btrim(${t.email})`),
        check("customers_completed_orders_count_check", sql`${t.completedOrdersCount} >= 0`),
        check("customers_abandoned_orders_count_check", sql`${t.abandonedOrdersCount} >= 0`),
    ],
);

export const products = pgTable(
    "products",
    {
        id: text().primaryKey(),
        name: text().notNull(),
        shortDescription: text().notNull(),
        category: productCategory(),
        inStock: integer().notNull(),
        allowSellingWhenOutOfStock: boolean().notNull().default(false),
        priceGbpMinor: minorUnits(),
        priceEurMinor: minorUnits(),
        createdAt: createdAt(),
        updatedAt: updatedAt(),
    },
    (t) => [
        index("products_category_idx").on(t.category),
        check("products_id_check", sql`btrim(${t.id}) <> ''`),
        check("products_in_stock_check", sql`${t.allowSellingWhenOutOfStock} OR ${t.inStock} >= 0`),
        check("products_price_gbp_minor_check", sql`${t.priceGbpMinor} >= 0`),
        check("products_price_eur_minor_check", sql`${t.priceEurMinor} >= 0`),
    ],
);

export const coupons = pgTable(
    "coupons",
    {
        id: uuidV7().primaryKey(),
        code: text().notNull(),
        codeNormalized: text()
            .notNull()
            .generatedAlwaysAs((): SQL => sql`upper(${coupons.code})`),
        discountRateBps: integer().notNull(),
        category: productCategory(),
        expired: boolean().notNull().default(false),
        createdAt: createdAt(),
        updatedAt: updatedAt(),
    },
    (t) => [
        unique("coupons_code_normalized_key").on(t.codeNormalized),
        check("coupons_code_check", sql`${t.code} <> '' AND ${t.code} = btrim(${t.code})`),
        check("coupons_code_format_check", sql`${t.code} ~ '^[A-Za-z0-9_-]{1,64}$'`),
        check(
            "coupons_discount_rate_bps_check",
            sql`${t.discountRateBps} > 0 AND ${t.discountRateBps} < 10000`,
        ),
    ],
);
