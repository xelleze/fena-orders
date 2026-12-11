import { sql } from "drizzle-orm";
import {
    check,
    foreignKey,
    index,
    integer,
    text,
    unique,
    uniqueIndex,
    uuid,
} from "drizzle-orm/pg-core";
import { minorUnits, pgTable, timestamptz, updatedAt, uuidV7 } from "./columns";
import { currency, paymentAttemptStatus, refundRequestStatus } from "./enums";
import { orders } from "./orders";

export const paymentAttempts = pgTable(
    "payment_attempts",
    {
        id: uuidV7().primaryKey(),
        orderId: uuid().notNull(),
        status: paymentAttemptStatus().notNull(),
        amountMinor: minorUnits().notNull(),
        currency: currency().notNull(),
        provider: text().notNull(),
        providerReference: text(),
        failureCode: text(),
        attemptedAt: timestamptz().notNull().defaultNow(),
    },
    (t) => [
        foreignKey({
            name: "payment_attempts_order_amount_fk",
            columns: [t.orderId, t.currency, t.amountMinor],
            foreignColumns: [orders.id, orders.currency, orders.totalMinor],
        }).onDelete("restrict"),
        unique("payment_attempts_id_status_key").on(t.id, t.status),
        unique("payment_attempts_id_currency_amount_minor_key").on(t.id, t.currency, t.amountMinor),
        uniqueIndex("payment_attempts_one_success_per_order_idx")
            .on(t.orderId)
            .where(sql`${t.status} = 'succeeded'`),
        index("payment_attempts_order_id_attempted_at_idx").on(t.orderId, t.attemptedAt),
        check("payment_attempts_amount_minor_check", sql`${t.amountMinor} >= 0`),
        check("payment_attempts_provider_check", sql`${t.provider} <> ''`),
        check(
            "payment_attempts_failure_code_check",
            sql`${t.status} = 'failed' OR ${t.failureCode} IS NULL`,
        ),
    ],
);

export const refundRequests = pgTable(
    "refund_requests",
    {
        id: uuidV7().primaryKey(),
        paymentAttemptId: uuid().notNull(),
        paymentStatus: paymentAttemptStatus().notNull().default("succeeded"),
        status: refundRequestStatus().notNull().default("pending"),
        requestedAt: timestamptz().notNull().defaultNow(),
        processingStartedAt: timestamptz(),
        leaseExpiresAt: timestamptz(),
        leaseToken: uuid(),
        attemptCount: integer().notNull().default(0),
        executionGeneration: integer().notNull().default(1),
        failureCode: text(),
        updatedAt: updatedAt(),
        completedAt: timestamptz(),
    },
    (t) => [
        foreignKey({
            name: "refund_requests_succeeded_payment_fk",
            columns: [t.paymentAttemptId, t.paymentStatus],
            foreignColumns: [paymentAttempts.id, paymentAttempts.status],
        }).onDelete("restrict"),
        unique("refund_requests_id_payment_attempt_id_key").on(t.id, t.paymentAttemptId),
        uniqueIndex("refund_requests_one_active_per_payment_idx")
            .on(t.paymentAttemptId)
            .where(sql`${t.status} IN ('pending', 'processing')`),
        index("refund_requests_payment_attempt_id_requested_at_idx").on(
            t.paymentAttemptId,
            t.requestedAt,
        ),
        check("refund_requests_payment_status_check", sql`${t.paymentStatus} = 'succeeded'`),
        check("refund_requests_attempt_count_check", sql`${t.attemptCount} >= 0`),
        check("refund_requests_execution_generation_check", sql`${t.executionGeneration} >= 1`),
        check(
            "refund_requests_status_check",
            sql`CASE ${t.status}
                WHEN 'pending' THEN ${t.completedAt} IS NULL
                WHEN 'processing' THEN ${t.completedAt} IS NULL AND ${t.leaseToken} IS NOT NULL
                    AND ${t.leaseExpiresAt} IS NOT NULL AND ${t.processingStartedAt} IS NOT NULL
                WHEN 'succeeded' THEN ${t.completedAt} IS NOT NULL AND ${t.failureCode} IS NULL
                WHEN 'failed' THEN ${t.completedAt} IS NOT NULL AND ${t.failureCode} IS NOT NULL
            END`,
        ),
        check(
            "refund_requests_lease_check",
            sql`${t.leaseExpiresAt} IS NULL OR ${t.processingStartedAt} IS NULL
                OR ${t.leaseExpiresAt} > ${t.processingStartedAt}`,
        ),
        check(
            "refund_requests_completed_at_check",
            sql`${t.completedAt} IS NULL OR ${t.completedAt} >= ${t.requestedAt}`,
        ),
    ],
);

export const refunds = pgTable(
    "refunds",
    {
        id: uuidV7().primaryKey(),
        refundRequestId: uuid().notNull(),
        paymentAttemptId: uuid().notNull(),
        amountMinor: minorUnits().notNull(),
        currency: currency().notNull(),
        provider: text().notNull(),
        providerReference: text(),
        completedAt: timestamptz().notNull().defaultNow(),
    },
    (t) => [
        foreignKey({
            name: "refunds_refund_request_payment_fk",
            columns: [t.refundRequestId, t.paymentAttemptId],
            foreignColumns: [refundRequests.id, refundRequests.paymentAttemptId],
        }).onDelete("restrict"),
        foreignKey({
            name: "refunds_payment_amount_fk",
            columns: [t.paymentAttemptId, t.currency, t.amountMinor],
            foreignColumns: [
                paymentAttempts.id,
                paymentAttempts.currency,
                paymentAttempts.amountMinor,
            ],
        }).onDelete("restrict"),
        unique("refunds_refund_request_id_key").on(t.refundRequestId),
        unique("refunds_payment_attempt_id_key").on(t.paymentAttemptId),
        check("refunds_amount_minor_check", sql`${t.amountMinor} >= 0`),
        check("refunds_provider_check", sql`${t.provider} <> ''`),
    ],
);
