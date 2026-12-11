import type { DB, TX } from "@orders/db";
import type { DbError } from "@orders/db/errors";
import { insertNotification } from "@orders/db/queries/notifications";
import { databaseClock, lockOrder } from "@orders/db/queries/orders";
import {
    claimRefundRequest,
    completeRefund,
    failAbandonedRefundRequest,
    findPaymentForRefund,
    findOpenRefundRequest,
    findRecoverableRefundRequests,
    findSucceededPayment,
    insertRefundRequest,
    refundRequestExists,
    restartFailedRefundRequest,
    settleFailedRefundAttempt,
} from "@orders/db/queries/refunds";
import { inTransaction } from "@orders/db/transaction";
import { isWithinRefundWindow, MAX_REFUND_ATTEMPTS } from "@orders/domain/payment";
import type { Currency } from "@orders/domain/reference";
import { NotFoundError, Result, type ResultValue } from "@orders/errors";
import { enqueue, type QueueClient, refundProcessingQueue, sendUnlessLive } from "@orders/queue";
import { callWithTimeout, type ProviderFailure } from "./external-call";
import type { Logger } from "./logger";
import { enqueueNotification } from "./notifications";
import {
    OrderNotRefundableError,
    RefundInProgressError,
    RefundNotRetryableError,
    RefundRecoveryRequiredError,
    RefundWindowClosedError,
} from "./order-errors";

export type RefundResult = { status: "succeeded"; reference: string } | ProviderFailure;

/** `refundRequestId` is the provider idempotency key: a repeated call must not refund twice. */
export type RefundProvider = {
    id: string;
    refund(
        request: {
            refundRequestId: string;
            paymentReference: string | null;
            amountMinor: bigint;
            currency: Currency;
        },
        signal: AbortSignal,
    ): Promise<RefundResult>;
};

export type RefundRequestView = {
    id: string;
    orderId: string;
    status: "pending";
    requestedAt: string;
};

export type RequestRefundError =
    | NotFoundError
    | OrderNotRefundableError
    | RefundWindowClosedError
    | RefundInProgressError
    | RefundRecoveryRequiredError
    | DbError;

const jobKey = (refund: { id: string; generation: number }) => `${refund.id}:${refund.generation}`;

function enqueueRefund(queue: QueueClient, tx: TX, refund: { id: string; generation: number }) {
    return enqueue(
        queue,
        tx,
        refundProcessingQueue,
        { refundRequestId: refund.id, generation: refund.generation },
        { singletonKey: jobKey(refund) },
    );
}

/**
 * Accepts a full refund and schedules its processing in the same transaction. Eligibility is
 * decided here, against the database clock, not when the worker gets to it (REF-01).
 */
export async function requestRefund(
    { queue }: { queue: QueueClient },
    tx: TX,
    orderId: string,
): Promise<ResultValue<RefundRequestView, RequestRefundError>> {
    const locked = await lockOrder(tx, orderId);
    if (!locked.ok) return locked;
    const order = locked.value;
    if (order === undefined) return Result.err(new NotFoundError());
    if (order.status !== "confirmed" || order.paidAt === null) {
        return Result.err(new OrderNotRefundableError());
    }

    const clock = await databaseClock(tx);
    if (!clock.ok) return clock;
    if (!isWithinRefundWindow(order.paidAt, clock.value)) {
        return Result.err(new RefundWindowClosedError());
    }

    const payment = await findSucceededPayment(tx, order.id);
    if (!payment.ok) return payment;
    if (payment.value === undefined) throw new Error("confirmed order without a payment");
    const open = await findOpenRefundRequest(tx, payment.value.id);
    if (!open.ok) return open;
    if (open.value?.status === "failed") return Result.err(new RefundRecoveryRequiredError());
    if (open.value !== undefined) return Result.err(new RefundInProgressError());

    const inserted = await insertRefundRequest(tx, {
        paymentAttemptId: payment.value.id,
        requestedAt: clock.value,
    });
    if (!inserted.ok) return inserted;
    await enqueueRefund(queue, tx, { id: inserted.value, generation: 1 });

    return Result.ok({
        id: inserted.value,
        orderId: order.id,
        status: "pending",
        requestedAt: clock.value.toISOString(),
    });
}

export type RefundRetryView = { id: string; status: "pending"; generation: number };

/**
 * Recovers a failed refund with its original request, so the provider sees the same idempotency
 * key. The window is not checked again: it was met when the request was accepted.
 */
export async function retryRefund(
    { queue }: { queue: QueueClient },
    tx: TX,
    target: { orderId: string; refundRequestId: string },
): Promise<ResultValue<RefundRetryView, NotFoundError | RefundNotRetryableError | DbError>> {
    const locked = await lockOrder(tx, target.orderId);
    if (!locked.ok) return locked;
    if (locked.value === undefined) return Result.err(new NotFoundError());
    const payment = await findSucceededPayment(tx, target.orderId);
    if (!payment.ok) return payment;
    if (payment.value === undefined) return Result.err(new NotFoundError());

    const restarted = await restartFailedRefundRequest(tx, {
        id: target.refundRequestId,
        paymentAttemptId: payment.value.id,
    });
    if (!restarted.ok) return restarted;
    if (restarted.value === undefined) {
        const exists = await refundRequestExists(tx, {
            id: target.refundRequestId,
            paymentAttemptId: payment.value.id,
        });
        if (!exists.ok) return exists;
        return Result.err(exists.value ? new RefundNotRetryableError() : new NotFoundError());
    }

    const refund = { id: target.refundRequestId, generation: restarted.value.generation };
    await enqueueRefund(queue, tx, refund);
    return Result.ok({ ...refund, status: "pending" });
}

/** Resends jobs for pending requests and lapsed leases whose job is gone; budgets and generations are kept. */
export async function recoverRefundJobs(
    { db, queue }: { db: DB; queue: QueueClient },
    limit: number,
): Promise<ResultValue<number, DbError>> {
    const candidates = await findRecoverableRefundRequests(db, limit);
    if (!candidates.ok) return candidates;
    const sent = await Promise.all(
        candidates.value.map((refund) =>
            sendUnlessLive(
                queue,
                refundProcessingQueue,
                { refundRequestId: refund.id, generation: refund.generation },
                jobKey(refund),
            ),
        ),
    );
    return Result.ok(sent.filter(Boolean).length);
}

export type RefundProcessingDependencies = {
    db: DB;
    queue: QueueClient;
    refunds: RefundProvider;
    timeoutMs: number;
    logger: Logger;
};

export type RefundOutcome = "skipped" | "succeeded" | "retry" | "failed";

export async function processRefund(
    { db, queue, refunds, timeoutMs, logger }: RefundProcessingDependencies,
    job: { refundRequestId: string; generation: number },
): Promise<ResultValue<RefundOutcome, DbError>> {
    const scope = {
        id: job.refundRequestId,
        generation: job.generation,
        maxAttempts: MAX_REFUND_ATTEMPTS,
    };
    const claimed = await claimRefundRequest(db, scope);
    if (!claimed.ok) return claimed;
    const request = claimed.value;
    if (request === undefined) {
        const abandoned = await failAbandonedRefundRequest(db, scope);
        if (!abandoned.ok) return abandoned;
        return Result.ok(abandoned.value ? "failed" : "skipped");
    }

    const payment = await findPaymentForRefund(db, request.paymentAttemptId);
    if (!payment.ok) return payment;

    const result = await callWithTimeout(
        (signal) =>
            refunds.refund(
                {
                    refundRequestId: request.id,
                    paymentReference: payment.value.providerReference,
                    amountMinor: payment.value.amountMinor,
                    currency: payment.value.currency,
                },
                signal,
            ),
        timeoutMs,
    );
    const log = { refundRequestId: request.id, attempt: request.attempt };

    if (result.status !== "succeeded") {
        const retry =
            result.status === "temporary_failure" && request.attempt < MAX_REFUND_ATTEMPTS;
        const settled = await settleFailedRefundAttempt(db, {
            id: request.id,
            leaseToken: request.leaseToken,
            status: retry ? "pending" : "failed",
            failureCode: result.code,
        });
        if (!settled.ok) return settled;
        logger.warn({ ...log, failureCode: result.code, retry }, "refund attempt failed");
        return Result.ok(settled.value ? (retry ? "retry" : "failed") : "skipped");
    }

    const completed = await inTransaction(db, async (tx) => {
        const done = await completeRefund(tx, {
            refundRequestId: request.id,
            leaseToken: request.leaseToken,
            payment: payment.value,
            provider: refunds.id,
            providerReference: result.reference,
        });
        if (!done.ok || !done.value) return done;

        const notification = await insertNotification(tx, {
            orderId: payment.value.orderId,
            type: "refund_confirmation",
            recipientEmail: payment.value.customerEmail,
        });
        if (!notification.ok) return notification;
        await enqueueNotification(queue, tx, notification.value);
        return Result.ok(true);
    });
    if (!completed.ok) return completed;
    if (!completed.value) {
        logger.warn(log, "refund lease lost before completion");
        return Result.ok("skipped");
    }
    logger.info({ ...log, providerReference: result.reference }, "refund completed");
    return Result.ok("succeeded");
}
