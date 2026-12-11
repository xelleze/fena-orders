import { createHash } from "node:crypto";
import type { DB, TX } from "@orders/db";
import { DbError, dbQuery, parseDbError } from "@orders/db/errors";
import { idempotencyKeys } from "@orders/db/schema";
import { AppError, ErrorCode, Result, type ResultValue } from "@orders/errors";
import { and, eq, isNotNull, sql } from "drizzle-orm";

export type IdempotencyScope = { operation: string; key: string; requestHash: string };
export type StoredResponse = { status: number; body: unknown };
export type IdempotentOutcome = { response: StoredResponse; replayed: boolean };

/** `commit: false` undoes the business writes but still stores the response, e.g. a rejection. */
export type Execution = { response: StoredResponse; commit: boolean };

export class IdempotencyKeyReusedError extends AppError<typeof ErrorCode.IDEMPOTENCY_KEY_REUSED> {
    override readonly name = "IdempotencyKeyReusedError";

    constructor() {
        super(
            ErrorCode.IDEMPOTENCY_KEY_REUSED,
            "This Idempotency-Key was already used for a different request. Use a new key.",
        );
    }
}

export function hashRequest(value: unknown) {
    const json = JSON.stringify(value, (_key, entry: unknown) =>
        entry !== null && typeof entry === "object" && !Array.isArray(entry)
            ? Object.fromEntries(
                  Object.entries(entry).toSorted(([left], [right]) =>
                      left < right ? -1 : Number(left > right),
                  ),
              )
            : entry,
    );
    return createHash("sha256").update(json, "utf8").digest("hex");
}

async function storedOutcome(
    db: DB,
    scope: IdempotencyScope,
): Promise<ResultValue<IdempotentOutcome | null, IdempotencyKeyReusedError | DbError>> {
    const rows = await dbQuery(
        db
            .select({
                requestHash: idempotencyKeys.requestHash,
                status: idempotencyKeys.responseStatus,
                body: idempotencyKeys.responseBody,
            })
            .from(idempotencyKeys)
            .where(
                and(
                    eq(idempotencyKeys.operation, scope.operation),
                    eq(idempotencyKeys.key, scope.key),
                    isNotNull(idempotencyKeys.completedAt),
                ),
            ),
    );
    if (!rows.ok) return rows;
    const row = rows.value[0];
    if (row === undefined || row.status === null) return Result.ok(null);
    if (row.requestHash !== scope.requestHash) return Result.err(new IdempotencyKeyReusedError());
    return Result.ok({ response: { status: row.status, body: row.body }, replayed: true });
}

class ClaimedConcurrently extends Error {}

class Discarded extends Error {
    constructor(readonly execution: Execution) {
        super("business writes discarded");
    }
}

class NotStored extends Error {
    constructor(readonly response: StoredResponse) {
        super("outcome not stored");
    }
}

/**
 * Runs an operation at most once per key. The key is claimed in the same transaction as the
 * business writes, so a concurrent request with the same key waits on the unique index and then
 * replays the committed outcome. 5xx outcomes are never stored, so the client may retry them.
 * `prepare` runs outside the transaction, for work such as an FX lookup that must not hold it open.
 */
export async function runIdempotently<Prepared>(
    db: DB,
    scope: IdempotencyScope,
    steps: {
        prepare: () => Promise<Prepared>;
        execute: (tx: TX, prepared: Prepared) => Promise<Execution>;
    },
): Promise<ResultValue<IdempotentOutcome, IdempotencyKeyReusedError | DbError>> {
    const stored = await storedOutcome(db, scope);
    if (!stored.ok) return stored;
    if (stored.value !== null) return Result.ok(stored.value);

    const prepared = await steps.prepare();

    try {
        return await db.transaction(async (tx) => {
            const claimed = await tx
                .insert(idempotencyKeys)
                .values(scope)
                .onConflictDoNothing({ target: [idempotencyKeys.operation, idempotencyKeys.key] })
                .returning({ id: idempotencyKeys.id });
            const claim = claimed[0];
            if (claim === undefined) throw new ClaimedConcurrently();

            let execution: Execution;
            try {
                execution = await tx.transaction(async (savepoint) => {
                    const result = await steps.execute(savepoint, prepared);
                    if (!result.commit) throw new Discarded(result);
                    return result;
                });
            } catch (error) {
                if (!(error instanceof Discarded)) throw error;
                execution = error.execution;
            }

            if (execution.response.status >= 500) throw new NotStored(execution.response);
            await tx
                .update(idempotencyKeys)
                .set({
                    responseStatus: execution.response.status,
                    responseBody: execution.response.body,
                    completedAt: sql`now()`,
                })
                .where(eq(idempotencyKeys.id, claim.id));
            return Result.ok({ response: execution.response, replayed: false });
        });
    } catch (error) {
        if (error instanceof NotStored)
            return Result.ok({ response: error.response, replayed: false });
        if (!(error instanceof ClaimedConcurrently)) return Result.err(parseDbError(error));
    }

    const winner = await storedOutcome(db, scope);
    if (!winner.ok) return winner;
    if (winner.value === null) {
        return Result.err(new DbError("idempotency key claimed without an outcome", null, null));
    }
    return Result.ok(winner.value);
}
