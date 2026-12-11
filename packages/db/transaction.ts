import { type ResultValue } from "@orders/errors";
import { type DbError, parseDbError } from "./errors";
import type { DB, TX } from "./index";

class RollbackSignal<E> extends Error {
    constructor(readonly result: { ok: false; error: E }) {
        super("Transaction rolled back by an unsuccessful Result");
    }
}

/**
 * Commits only when the callback resolves with an ok Result. An err Result or a thrown error rolls
 * back every write made through `tx`, including jobs enqueued with it.
 */
export async function inTransaction<T, E>(
    db: DB,
    fn: (tx: TX) => Promise<ResultValue<T, E>>,
): Promise<ResultValue<T, E | DbError>> {
    try {
        return await db.transaction(async (tx) => {
            const result = await fn(tx);
            if (!result.ok) throw new RollbackSignal(result);
            return result;
        });
    } catch (error) {
        if (error instanceof RollbackSignal) return error.result as { ok: false; error: E };
        return { ok: false, error: parseDbError(error) };
    }
}
