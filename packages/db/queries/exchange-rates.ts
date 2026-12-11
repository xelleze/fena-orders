import { Result } from "@orders/errors";
import { and, eq, lte, sql } from "drizzle-orm";
import { dbQuery } from "../errors";
import type { DB } from "../index";
import { exchangeRates } from "../schema";

const rateColumns = {
    rate: exchangeRates.rate,
    provider: exchangeRates.provider,
    observedAt: exchangeRates.observedAt,
    retrievedAt: exchangeRates.retrievedAt,
};

export type ExchangeRateRow = {
    rate: string;
    provider: string;
    observedAt: Date;
    retrievedAt: Date;
};

export async function findGbpEurRate(db: DB, provider: string) {
    const result = await dbQuery<ExchangeRateRow[]>(
        db
            .select(rateColumns)
            .from(exchangeRates)
            .where(
                and(
                    eq(exchangeRates.provider, provider),
                    eq(exchangeRates.baseCurrency, "GBP"),
                    eq(exchangeRates.quoteCurrency, "EUR"),
                ),
            )
            .limit(1),
    );
    return result.ok ? Result.ok(result.value[0]) : result;
}

/**
 * Writes only when the observation is at least as new as the stored one, so a slow refresh that
 * finishes after a newer one cannot roll the cache back. Returns `undefined` when it lost that race.
 */
export async function saveGbpEurRate(db: DB, row: ExchangeRateRow) {
    const result = await dbQuery<ExchangeRateRow[]>(
        db
            .insert(exchangeRates)
            .values({ baseCurrency: "GBP", quoteCurrency: "EUR", ...row })
            .onConflictDoUpdate({
                target: [
                    exchangeRates.provider,
                    exchangeRates.baseCurrency,
                    exchangeRates.quoteCurrency,
                ],
                set: {
                    rate: sql`excluded.rate`,
                    observedAt: sql`excluded.observed_at`,
                    retrievedAt: sql`excluded.retrieved_at`,
                },
                setWhere: lte(exchangeRates.observedAt, sql`excluded.observed_at`),
            })
            .returning(rateColumns),
    );
    return result.ok ? Result.ok(result.value[0]) : result;
}
