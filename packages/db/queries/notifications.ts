import type { NotificationStatus, NotificationType } from "@orders/domain/notification";
import { Result } from "@orders/errors";
import { and, asc, eq, gte, lt, lte, or, sql } from "drizzle-orm";
import { dbQuery } from "../errors";
import type { DB, TX } from "../index";
import { emailDeliveries, notifications } from "../schema";

type Executor = DB | TX;

/** Longer than the provider timeout, shorter than the job's `expireInSeconds`. */
const LEASE_SECONDS = 60;

export async function insertNotification(
    tx: TX,
    notification: { orderId: string; type: NotificationType; recipientEmail: string },
) {
    const inserted = await dbQuery(
        tx.insert(notifications).values(notification).returning({
            id: notifications.id,
            generation: notifications.executionGeneration,
        }),
    );
    if (!inserted.ok) return inserted;
    const row = inserted.value[0];
    if (row === undefined) throw new Error("notification insert returned no row");
    return Result.ok(row);
}

/**
 * Takes a lease on the notification for one delivery attempt. Only the job of the current
 * generation can claim it, and only while it is pending or its previous lease has lapsed, so a
 * duplicate or stale job claims nothing.
 */
export async function claimNotification(
    db: Executor,
    claim: { id: string; generation: number; maxAttempts: number },
) {
    const claimed = await dbQuery(
        db
            .update(notifications)
            .set({
                status: "processing",
                leaseToken: sql`gen_random_uuid()`,
                leaseExpiresAt: sql`clock_timestamp() + make_interval(secs => ${LEASE_SECONDS})`,
                attemptCount: sql`${notifications.attemptCount} + 1`,
            })
            .where(
                and(
                    eq(notifications.id, claim.id),
                    eq(notifications.executionGeneration, claim.generation),
                    lt(notifications.attemptCount, claim.maxAttempts),
                    or(
                        eq(notifications.status, "pending"),
                        and(
                            eq(notifications.status, "processing"),
                            lte(notifications.leaseExpiresAt, sql`clock_timestamp()`),
                        ),
                    ),
                ),
            )
            .returning({
                id: notifications.id,
                orderId: notifications.orderId,
                type: notifications.type,
                recipientEmail: notifications.recipientEmail,
                attempt: notifications.attemptCount,
                leaseToken: notifications.leaseToken,
            }),
    );
    if (!claimed.ok) return claimed;
    const row = claimed.value[0];
    if (row === undefined) return Result.ok(row);
    if (row.leaseToken === null) throw new Error("claimed notification has no lease token");
    return Result.ok({ ...row, leaseToken: row.leaseToken });
}

/** A run that died holding the lease of the last allowed attempt leaves nothing to retry it. */
export async function failAbandonedNotification(
    db: Executor,
    claim: { id: string; generation: number; maxAttempts: number },
) {
    const failed = await dbQuery(
        db
            .update(notifications)
            .set({
                status: "failed",
                leaseToken: null,
                leaseExpiresAt: null,
                lastFailureCode: "lease_expired",
            })
            .where(
                and(
                    eq(notifications.id, claim.id),
                    eq(notifications.executionGeneration, claim.generation),
                    eq(notifications.status, "processing"),
                    gte(notifications.attemptCount, claim.maxAttempts),
                    lte(notifications.leaseExpiresAt, sql`clock_timestamp()`),
                ),
            )
            .returning({ id: notifications.id }),
    );
    return failed.ok ? Result.ok(failed.value.length === 1) : failed;
}

/** Pending notifications and lapsed leases, oldest first; the sweep resends their jobs if none is live. */
export function findRecoverableNotifications(db: Executor, limit: number) {
    return dbQuery(
        db
            .select({ id: notifications.id, generation: notifications.executionGeneration })
            .from(notifications)
            .where(
                or(
                    eq(notifications.status, "pending"),
                    and(
                        eq(notifications.status, "processing"),
                        lte(notifications.leaseExpiresAt, sql`clock_timestamp()`),
                    ),
                ),
            )
            .orderBy(asc(notifications.updatedAt), asc(notifications.id))
            .limit(limit),
    );
}

export async function settleNotification(
    db: Executor,
    settlement: {
        id: string;
        leaseToken: string;
        status: Exclude<NotificationStatus, "processing">;
        failureCode: string | null;
    },
) {
    const settled = await dbQuery(
        db
            .update(notifications)
            .set({
                status: settlement.status,
                leaseToken: null,
                leaseExpiresAt: null,
                sentAt: settlement.status === "sent" ? sql`clock_timestamp()` : null,
                ...(settlement.failureCode === null
                    ? {}
                    : { lastFailureCode: settlement.failureCode }),
            })
            .where(
                and(
                    eq(notifications.id, settlement.id),
                    eq(notifications.status, "processing"),
                    eq(notifications.leaseToken, settlement.leaseToken),
                ),
            )
            .returning({ id: notifications.id }),
    );
    return settled.ok ? Result.ok(settled.value.length === 1) : settled;
}

export async function restartFailedNotification(tx: TX, target: { id: string; orderId: string }) {
    const restarted = await dbQuery(
        tx
            .update(notifications)
            .set({
                status: "pending",
                attemptCount: 0,
                executionGeneration: sql`${notifications.executionGeneration} + 1`,
            })
            .where(
                and(
                    eq(notifications.id, target.id),
                    eq(notifications.orderId, target.orderId),
                    eq(notifications.status, "failed"),
                ),
            )
            .returning({ generation: notifications.executionGeneration }),
    );
    return restarted.ok ? Result.ok(restarted.value[0]) : restarted;
}

export async function notificationExists(db: Executor, target: { id: string; orderId: string }) {
    const found = await dbQuery(
        db
            .select({ id: notifications.id })
            .from(notifications)
            .where(and(eq(notifications.id, target.id), eq(notifications.orderId, target.orderId))),
    );
    return found.ok ? Result.ok(found.value.length === 1) : found;
}

export function findOrderNotifications(db: Executor, orderId: string) {
    return dbQuery(
        db
            .select({
                id: notifications.id,
                type: notifications.type,
                status: notifications.status,
                recipientEmail: notifications.recipientEmail,
                attemptCount: notifications.attemptCount,
                executionGeneration: notifications.executionGeneration,
                lastFailureCode: notifications.lastFailureCode,
                sentAt: notifications.sentAt,
                createdAt: notifications.createdAt,
            })
            .from(notifications)
            .where(eq(notifications.orderId, orderId))
            .orderBy(asc(notifications.createdAt), asc(notifications.id)),
    );
}

/**
 * The simulated provider's durable outbox: one delivery per notification, so a repeated send after
 * a crash or lost response returns the first delivery instead of sending again.
 */
export async function recordEmailDelivery(
    db: Executor,
    delivery: {
        notificationId: string;
        providerReference: string;
        subject: string;
        htmlBody: string;
        textBody: string;
    },
) {
    const inserted = await dbQuery(
        db
            .insert(emailDeliveries)
            .values(delivery)
            .onConflictDoNothing({ target: emailDeliveries.notificationId })
            .returning({ providerReference: emailDeliveries.providerReference }),
    );
    if (!inserted.ok) return inserted;
    const created = inserted.value[0];
    if (created !== undefined) return Result.ok({ ...created, duplicate: false });

    const existing = await dbQuery(
        db
            .select({ providerReference: emailDeliveries.providerReference })
            .from(emailDeliveries)
            .where(eq(emailDeliveries.notificationId, delivery.notificationId)),
    );
    if (!existing.ok) return existing;
    const row = existing.value[0];
    if (row === undefined) throw new Error("email delivery conflict without a row");
    return Result.ok({ ...row, duplicate: true });
}
