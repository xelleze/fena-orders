import type { Currency } from "@orders/domain/reference";
import { Result } from "@orders/errors";
import { and, asc, eq, gte, inArray, lt, lte, or, sql } from "drizzle-orm";
import { dbQuery } from "../errors";
import type { DB, TX } from "../index";
import { orders, paymentAttempts, refundRequests, refunds } from "../schema";

type Executor = DB | TX;

const LEASE_SECONDS = 60;

export async function findSucceededPayment(db: Executor, orderId: string) {
    const found = await dbQuery(
        db
            .select({ id: paymentAttempts.id })
            .from(paymentAttempts)
            .where(
                and(eq(paymentAttempts.orderId, orderId), eq(paymentAttempts.status, "succeeded")),
            ),
    );
    return found.ok ? Result.ok(found.value[0]) : found;
}

/** A payment has at most one unsucceeded request: new requests are refused once one exists. */
export async function findOpenRefundRequest(db: Executor, paymentAttemptId: string) {
    const found = await dbQuery(
        db
            .select({ id: refundRequests.id, status: refundRequests.status })
            .from(refundRequests)
            .where(
                and(
                    eq(refundRequests.paymentAttemptId, paymentAttemptId),
                    inArray(refundRequests.status, ["pending", "processing", "failed"]),
                ),
            ),
    );
    return found.ok ? Result.ok(found.value[0]) : found;
}

export async function insertRefundRequest(
    tx: TX,
    request: { paymentAttemptId: string; requestedAt: Date },
) {
    const inserted = await dbQuery(
        tx.insert(refundRequests).values(request).returning({ id: refundRequests.id }),
    );
    if (!inserted.ok) return inserted;
    const row = inserted.value[0];
    if (row === undefined) throw new Error("refund request insert returned no row");
    return Result.ok(row.id);
}

type RefundClaim = { id: string; generation: number; maxAttempts: number };

export async function claimRefundRequest(db: Executor, claim: RefundClaim) {
    const claimed = await dbQuery(
        db
            .update(refundRequests)
            .set({
                status: "processing",
                leaseToken: sql`gen_random_uuid()`,
                processingStartedAt: sql`clock_timestamp()`,
                leaseExpiresAt: sql`clock_timestamp() + make_interval(secs => ${LEASE_SECONDS})`,
                attemptCount: sql`${refundRequests.attemptCount} + 1`,
            })
            .where(
                and(
                    eq(refundRequests.id, claim.id),
                    eq(refundRequests.executionGeneration, claim.generation),
                    lt(refundRequests.attemptCount, claim.maxAttempts),
                    or(
                        eq(refundRequests.status, "pending"),
                        and(
                            eq(refundRequests.status, "processing"),
                            lte(refundRequests.leaseExpiresAt, sql`clock_timestamp()`),
                        ),
                    ),
                ),
            )
            .returning({
                id: refundRequests.id,
                paymentAttemptId: refundRequests.paymentAttemptId,
                attempt: refundRequests.attemptCount,
                leaseToken: refundRequests.leaseToken,
            }),
    );
    if (!claimed.ok) return claimed;
    const row = claimed.value[0];
    if (row === undefined) return Result.ok(row);
    if (row.leaseToken === null) throw new Error("claimed refund request has no lease token");
    return Result.ok({ ...row, leaseToken: row.leaseToken });
}

export async function failAbandonedRefundRequest(db: Executor, claim: RefundClaim) {
    const failed = await dbQuery(
        db
            .update(refundRequests)
            .set({
                status: "failed",
                leaseToken: null,
                leaseExpiresAt: null,
                failureCode: "lease_expired",
                completedAt: sql`clock_timestamp()`,
            })
            .where(
                and(
                    eq(refundRequests.id, claim.id),
                    eq(refundRequests.executionGeneration, claim.generation),
                    eq(refundRequests.status, "processing"),
                    gte(refundRequests.attemptCount, claim.maxAttempts),
                    lte(refundRequests.leaseExpiresAt, sql`clock_timestamp()`),
                ),
            )
            .returning({ id: refundRequests.id }),
    );
    return failed.ok ? Result.ok(failed.value.length === 1) : failed;
}

/**
 * Manual recovery of a failed request: the same request, and so the same provider idempotency key,
 * gets a new execution generation and a fresh attempt budget.
 */
export async function restartFailedRefundRequest(
    tx: TX,
    target: { id: string; paymentAttemptId: string },
) {
    const restarted = await dbQuery(
        tx
            .update(refundRequests)
            .set({
                status: "pending",
                completedAt: null,
                attemptCount: 0,
                executionGeneration: sql`${refundRequests.executionGeneration} + 1`,
            })
            .where(
                and(
                    eq(refundRequests.id, target.id),
                    eq(refundRequests.paymentAttemptId, target.paymentAttemptId),
                    eq(refundRequests.status, "failed"),
                ),
            )
            .returning({ generation: refundRequests.executionGeneration }),
    );
    return restarted.ok ? Result.ok(restarted.value[0]) : restarted;
}

export async function refundRequestExists(
    db: Executor,
    target: { id: string; paymentAttemptId: string },
) {
    const found = await dbQuery(
        db
            .select({ id: refundRequests.id })
            .from(refundRequests)
            .where(
                and(
                    eq(refundRequests.id, target.id),
                    eq(refundRequests.paymentAttemptId, target.paymentAttemptId),
                ),
            ),
    );
    return found.ok ? Result.ok(found.value.length === 1) : found;
}

/** Pending requests and lapsed leases, oldest first; the sweep resends their jobs if none is live. */
export function findRecoverableRefundRequests(db: Executor, limit: number) {
    return dbQuery(
        db
            .select({ id: refundRequests.id, generation: refundRequests.executionGeneration })
            .from(refundRequests)
            .where(
                or(
                    eq(refundRequests.status, "pending"),
                    and(
                        eq(refundRequests.status, "processing"),
                        lte(refundRequests.leaseExpiresAt, sql`clock_timestamp()`),
                    ),
                ),
            )
            .orderBy(asc(refundRequests.updatedAt), asc(refundRequests.id))
            .limit(limit),
    );
}

export async function settleFailedRefundAttempt(
    db: Executor,
    settlement: {
        id: string;
        leaseToken: string;
        status: "pending" | "failed";
        failureCode: string;
    },
) {
    const settled = await dbQuery(
        db
            .update(refundRequests)
            .set({
                status: settlement.status,
                leaseToken: null,
                leaseExpiresAt: null,
                failureCode: settlement.failureCode,
                completedAt: settlement.status === "failed" ? sql`clock_timestamp()` : null,
            })
            .where(
                and(
                    eq(refundRequests.id, settlement.id),
                    eq(refundRequests.status, "processing"),
                    eq(refundRequests.leaseToken, settlement.leaseToken),
                ),
            )
            .returning({ id: refundRequests.id }),
    );
    return settled.ok ? Result.ok(settled.value.length === 1) : settled;
}

/**
 * Marks the request succeeded, records the refund and refunds the order. Returns `false` when the
 * attempt lost its lease, in which case nothing was written.
 */
export async function completeRefund(
    tx: TX,
    completion: {
        refundRequestId: string;
        leaseToken: string;
        payment: { id: string; orderId: string; amountMinor: bigint; currency: Currency };
        provider: string;
        providerReference: string;
    },
) {
    const order = await dbQuery(
        tx
            .select({ id: orders.id })
            .from(orders)
            .where(eq(orders.id, completion.payment.orderId))
            .for("update"),
    );
    if (!order.ok) return order;

    const succeeded = await dbQuery(
        tx
            .update(refundRequests)
            .set({
                status: "succeeded",
                leaseToken: null,
                leaseExpiresAt: null,
                failureCode: null,
                completedAt: sql`clock_timestamp()`,
            })
            .where(
                and(
                    eq(refundRequests.id, completion.refundRequestId),
                    eq(refundRequests.status, "processing"),
                    eq(refundRequests.leaseToken, completion.leaseToken),
                ),
            )
            .returning({ completedAt: refundRequests.completedAt }),
    );
    if (!succeeded.ok) return succeeded;
    const completedAt = succeeded.value[0]?.completedAt;
    if (completedAt === undefined || completedAt === null) return Result.ok(false);

    const refunded = await dbQuery(
        tx.insert(refunds).values({
            refundRequestId: completion.refundRequestId,
            paymentAttemptId: completion.payment.id,
            amountMinor: completion.payment.amountMinor,
            currency: completion.payment.currency,
            provider: completion.provider,
            providerReference: completion.providerReference,
            completedAt,
        }),
    );
    if (!refunded.ok) return refunded;

    const updated = await dbQuery(
        tx
            .update(orders)
            .set({ status: "refunded", refundedAt: completedAt })
            .where(and(eq(orders.id, completion.payment.orderId), eq(orders.status, "confirmed")))
            .returning({ id: orders.id }),
    );
    if (!updated.ok) return updated;
    if (updated.value.length !== 1) throw new Error("refunded order was not confirmed");
    return Result.ok(true);
}

export async function findPaymentForRefund(db: Executor, paymentAttemptId: string) {
    const found = await dbQuery(
        db
            .select({
                id: paymentAttempts.id,
                orderId: paymentAttempts.orderId,
                amountMinor: paymentAttempts.amountMinor,
                currency: paymentAttempts.currency,
                providerReference: paymentAttempts.providerReference,
                customerEmail: orders.customerEmail,
            })
            .from(paymentAttempts)
            .innerJoin(orders, eq(orders.id, paymentAttempts.orderId))
            .where(eq(paymentAttempts.id, paymentAttemptId)),
    );
    if (!found.ok) return found;
    const row = found.value[0];
    if (row === undefined) throw new Error("refund request without its payment");
    return Result.ok(row);
}

export async function findOrderRefunds(db: Executor, orderId: string) {
    const requests = await dbQuery(
        db
            .select({
                id: refundRequests.id,
                status: refundRequests.status,
                attemptCount: refundRequests.attemptCount,
                executionGeneration: refundRequests.executionGeneration,
                failureCode: refundRequests.failureCode,
                requestedAt: refundRequests.requestedAt,
                completedAt: refundRequests.completedAt,
            })
            .from(refundRequests)
            .innerJoin(paymentAttempts, eq(paymentAttempts.id, refundRequests.paymentAttemptId))
            .where(eq(paymentAttempts.orderId, orderId))
            .orderBy(asc(refundRequests.requestedAt), asc(refundRequests.id)),
    );
    if (!requests.ok) return requests;
    const refund = await dbQuery(
        db
            .select({
                id: refunds.id,
                refundRequestId: refunds.refundRequestId,
                amountMinor: refunds.amountMinor,
                currency: refunds.currency,
                completedAt: refunds.completedAt,
            })
            .from(refunds)
            .innerJoin(paymentAttempts, eq(paymentAttempts.id, refunds.paymentAttemptId))
            .where(eq(paymentAttempts.orderId, orderId)),
    );
    if (!refund.ok) return refund;
    return Result.ok({ requests: requests.value, refund: refund.value[0] ?? null });
}
