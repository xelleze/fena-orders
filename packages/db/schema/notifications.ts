import { sql } from "drizzle-orm";
import { check, index, integer, text, unique, uuid } from "drizzle-orm/pg-core";
import { createdAt, pgTable, timestamptz, updatedAt, uuidV7 } from "./columns";
import { notificationStatus, notificationType } from "./enums";
import { orders } from "./orders";

export const notifications = pgTable(
    "notifications",
    {
        id: uuidV7().primaryKey(),
        orderId: uuid()
            .notNull()
            .references(() => orders.id, { onDelete: "restrict" }),
        type: notificationType().notNull(),
        recipientEmail: text().notNull(),
        status: notificationStatus().notNull().default("pending"),
        attemptCount: integer().notNull().default(0),
        executionGeneration: integer().notNull().default(1),
        leaseToken: uuid(),
        leaseExpiresAt: timestamptz(),
        lastFailureCode: text(),
        sentAt: timestamptz(),
        createdAt: createdAt(),
        updatedAt: updatedAt(),
    },
    (t) => [
        unique("notifications_order_id_type_key").on(t.orderId, t.type),
        index("notifications_status_lease_expires_at_idx").on(t.status, t.leaseExpiresAt, t.id),
        check("notifications_recipient_email_check", sql`${t.recipientEmail} <> ''`),
        check("notifications_attempt_count_check", sql`${t.attemptCount} >= 0`),
        check("notifications_execution_generation_check", sql`${t.executionGeneration} >= 1`),
        check(
            "notifications_status_check",
            sql`CASE ${t.status}
                WHEN 'sent' THEN ${t.sentAt} IS NOT NULL
                WHEN 'processing' THEN ${t.sentAt} IS NULL AND ${t.leaseToken} IS NOT NULL AND ${t.leaseExpiresAt} IS NOT NULL
                ELSE ${t.sentAt} IS NULL
            END`,
        ),
    ],
);

export const emailDeliveries = pgTable(
    "email_deliveries",
    {
        id: uuidV7().primaryKey(),
        notificationId: uuid()
            .notNull()
            .references(() => notifications.id, { onDelete: "restrict" }),
        providerReference: text().notNull(),
        subject: text().notNull(),
        htmlBody: text().notNull(),
        textBody: text().notNull(),
        deliveredAt: timestamptz().notNull().defaultNow(),
    },
    (t) => [
        unique("email_deliveries_notification_id_key").on(t.notificationId),
        check("email_deliveries_provider_reference_check", sql`${t.providerReference} <> ''`),
    ],
);
