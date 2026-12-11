import { sql } from "drizzle-orm";
import { check, integer, jsonb, numeric, text, unique } from "drizzle-orm/pg-core";
import { createdAt, pgTable, timestamptz, uuidV7 } from "./columns";
import { currency } from "./enums";

export const exchangeRates = pgTable(
    "exchange_rates",
    {
        id: uuidV7().primaryKey(),
        baseCurrency: currency().notNull(),
        quoteCurrency: currency().notNull(),
        rate: numeric().notNull(),
        provider: text().notNull(),
        observedAt: timestamptz().notNull(),
        retrievedAt: timestamptz().notNull(),
    },
    (t) => [
        unique("exchange_rates_provider_pair_key").on(t.provider, t.baseCurrency, t.quoteCurrency),
        check(
            "exchange_rates_pair_check",
            sql`${t.baseCurrency} = 'GBP' AND ${t.quoteCurrency} = 'EUR'`,
        ),
        check("exchange_rates_rate_check", sql`${t.rate} > 0`),
        check("exchange_rates_provider_check", sql`${t.provider} <> ''`),
    ],
);

export const idempotencyKeys = pgTable(
    "idempotency_keys",
    {
        id: uuidV7().primaryKey(),
        operation: text().notNull(),
        key: text().notNull(),
        requestHash: text().notNull(),
        responseStatus: integer(),
        responseBody: jsonb(),
        createdAt: createdAt(),
        completedAt: timestamptz(),
    },
    (t) => [
        unique("idempotency_keys_operation_key_key").on(t.operation, t.key),
        check("idempotency_keys_operation_check", sql`${t.operation} <> ''`),
        check("idempotency_keys_key_check", sql`${t.key} <> ''`),
        check("idempotency_keys_request_hash_check", sql`${t.requestHash} <> ''`),
        check(
            "idempotency_keys_completion_check",
            sql`(${t.completedAt} IS NULL AND ${t.responseStatus} IS NULL AND ${t.responseBody} IS NULL)
                OR (${t.completedAt} IS NOT NULL AND ${t.responseStatus} BETWEEN 100 AND 599)`,
        ),
    ],
);
