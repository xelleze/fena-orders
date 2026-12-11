import type { DB, TX } from "@orders/db";
import type { DbError } from "@orders/db/errors";
import {
    claimNotification,
    failAbandonedNotification,
    findRecoverableNotifications,
    notificationExists,
    restartFailedNotification,
    settleNotification,
} from "@orders/db/queries/notifications";
import { findOrder } from "@orders/db/queries/orders";
import { findOrderRefunds } from "@orders/db/queries/refunds";
import { MAX_NOTIFICATION_ATTEMPTS, type NotificationType } from "@orders/domain/notification";
import { NotFoundError, Result, type ResultValue } from "@orders/errors";
import {
    enqueue,
    notificationDeliveryQueue,
    type QueueClient,
    sendUnlessLive,
} from "@orders/queue";
import { type EmailMessage, renderOrderConfirmation, renderRefundConfirmation } from "./emails";
import { callWithTimeout, type ProviderFailure } from "./external-call";
import type { Logger } from "./logger";
import { NotificationNotRetryableError } from "./order-errors";

export type EmailSendResult =
    | { status: "sent"; reference: string; duplicate: boolean }
    | ProviderFailure;

/**
 * `notificationId` is the provider idempotency key. `attempt` exists only so the simulator can
 * behave deterministically across worker restarts; a real provider would ignore it.
 */
export type EmailProvider = {
    id: string;
    send(
        request: { notificationId: string; attempt: number; message: EmailMessage },
        signal: AbortSignal,
    ): Promise<EmailSendResult>;
};

export type DeliveryDependencies = {
    db: DB;
    email: EmailProvider;
    timeoutMs: number;
    logger: Logger;
};

export type DeliveryOutcome = "skipped" | "sent" | "retry" | "failed";

const jobKey = (notification: { id: string; generation: number }) =>
    `${notification.id}:${notification.generation}`;

export function enqueueNotification(
    queue: QueueClient,
    tx: TX,
    notification: { id: string; generation: number },
) {
    return enqueue(
        queue,
        tx,
        notificationDeliveryQueue,
        { notificationId: notification.id, generation: notification.generation },
        { singletonKey: jobKey(notification) },
    );
}

/** Resends jobs for pending notifications and lapsed leases whose job is gone; budgets and generations are kept. */
export async function recoverNotificationJobs(
    { db, queue }: { db: DB; queue: QueueClient },
    limit: number,
): Promise<ResultValue<number, DbError>> {
    const candidates = await findRecoverableNotifications(db, limit);
    if (!candidates.ok) return candidates;
    const sent = await Promise.all(
        candidates.value.map((notification) =>
            sendUnlessLive(
                queue,
                notificationDeliveryQueue,
                { notificationId: notification.id, generation: notification.generation },
                jobKey(notification),
            ),
        ),
    );
    return Result.ok(sent.filter(Boolean).length);
}

async function composeMessage(
    db: DB,
    notification: { orderId: string; type: NotificationType; recipientEmail: string },
): Promise<ResultValue<EmailMessage, DbError>> {
    const found = await findOrder(db, notification.orderId);
    if (!found.ok) return found;
    if (found.value === undefined) throw new Error("notification without its order");
    const { order, items } = found.value;

    if (notification.type === "order_confirmation") {
        return Result.ok(
            renderOrderConfirmation({
                orderId: order.id,
                customerName: order.customerName,
                recipientEmail: notification.recipientEmail,
                currency: order.currency,
                vatRateBps: order.vatRateBps,
                lines: items.map((item) => ({
                    name: item.productName,
                    quantity: item.quantity,
                    subtotalMinor: item.subtotalMinor,
                })),
                totals: order,
            }),
        );
    }

    const refunds = await findOrderRefunds(db, order.id);
    if (!refunds.ok) return refunds;
    const { refund } = refunds.value;
    if (refund === null) throw new Error("refund confirmation without a refund");
    return Result.ok(
        renderRefundConfirmation({
            orderId: order.id,
            refundId: refund.id,
            customerName: order.customerName,
            recipientEmail: notification.recipientEmail,
            amountMinor: refund.amountMinor,
            currency: refund.currency,
        }),
    );
}

export async function deliverNotification(
    { db, email, timeoutMs, logger }: DeliveryDependencies,
    job: { notificationId: string; generation: number },
): Promise<ResultValue<DeliveryOutcome, DbError>> {
    const scope = {
        id: job.notificationId,
        generation: job.generation,
        maxAttempts: MAX_NOTIFICATION_ATTEMPTS,
    };
    const claimed = await claimNotification(db, scope);
    if (!claimed.ok) return claimed;
    const notification = claimed.value;
    if (notification === undefined) {
        const abandoned = await failAbandonedNotification(db, scope);
        if (!abandoned.ok) return abandoned;
        return Result.ok(abandoned.value ? "failed" : "skipped");
    }

    const message = await composeMessage(db, notification);
    if (!message.ok) return message;

    const result = await callWithTimeout(
        (signal) =>
            email.send(
                {
                    notificationId: notification.id,
                    attempt: notification.attempt,
                    message: message.value,
                },
                signal,
            ),
        timeoutMs,
    );

    const outcome: DeliveryOutcome =
        result.status === "sent"
            ? "sent"
            : result.status === "temporary_failure" &&
                notification.attempt < MAX_NOTIFICATION_ATTEMPTS
              ? "retry"
              : "failed";
    const settled = await settleNotification(db, {
        id: notification.id,
        leaseToken: notification.leaseToken,
        status: outcome === "sent" ? "sent" : outcome === "retry" ? "pending" : "failed",
        failureCode: result.status === "sent" ? null : result.code,
    });
    if (!settled.ok) return settled;
    if (!settled.value) {
        logger.warn({ notificationId: notification.id }, "notification lease lost before settling");
        return Result.ok("skipped");
    }

    logger.info(
        {
            notificationId: notification.id,
            attempt: notification.attempt,
            outcome,
            ...(result.status === "sent"
                ? { providerReference: result.reference, duplicate: result.duplicate }
                : { failureCode: result.code }),
        },
        "notification delivery attempted",
    );
    return Result.ok(outcome);
}

export type NotificationRetryView = { id: string; status: "pending"; generation: number };

export async function retryNotification(
    { queue }: { queue: QueueClient },
    tx: TX,
    target: { orderId: string; notificationId: string },
): Promise<
    ResultValue<NotificationRetryView, NotFoundError | NotificationNotRetryableError | DbError>
> {
    const restarted = await restartFailedNotification(tx, {
        id: target.notificationId,
        orderId: target.orderId,
    });
    if (!restarted.ok) return restarted;
    if (restarted.value === undefined) {
        const exists = await notificationExists(tx, {
            id: target.notificationId,
            orderId: target.orderId,
        });
        if (!exists.ok) return exists;
        return Result.err(exists.value ? new NotificationNotRetryableError() : new NotFoundError());
    }

    const { generation } = restarted.value;
    await enqueueNotification(queue, tx, { id: target.notificationId, generation });
    return Result.ok({ id: target.notificationId, status: "pending", generation });
}
