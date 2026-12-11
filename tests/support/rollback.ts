import type { DB, TX } from "@orders/db";
import { type DbError, parseDbError } from "@orders/db/errors";

class Discard extends Error {}

export async function inRollback(db: DB, fn: (tx: TX) => Promise<void>) {
    try {
        await db.transaction(async (tx) => {
            await fn(tx);
            throw new Discard();
        });
    } catch (error) {
        if (!(error instanceof Discard)) throw error;
    }
}

export async function rejection(
    tx: TX,
    operation: (savepoint: TX) => Promise<unknown>,
): Promise<DbError> {
    try {
        await tx.transaction(async (savepoint) => {
            await operation(savepoint);
        });
    } catch (error) {
        return parseDbError(error);
    }
    throw new Error("expected the database to reject the operation");
}
