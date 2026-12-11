import type { DB } from "@orders/db";
import type { DbError } from "@orders/db/errors";
import {
    type ExchangeRateRow,
    findGbpEurRate,
    saveGbpEurRate,
} from "@orders/db/queries/exchange-rates";
import { type Decimal, formatDecimal, parsePositiveDecimal } from "@orders/domain/decimal";
import {
    type ExchangeRateSnapshot,
    isAcceptableObservation,
    isDueForRefresh,
    observationAgeDays,
    utcDateText,
} from "@orders/domain/fx";
import { AppError, ErrorCode, Result, type ResultValue } from "@orders/errors";
import type { Logger } from "./logger";

export type ExchangeRateQuote = { rate: Decimal; observedAt: Date };

export type ExchangeRateFetchFailure = {
    retryable: boolean;
    reason: "timeout" | "network" | "http_status" | "invalid_response";
};

/** A GBP→EUR source. `id` keys its cache row, so simulated and live rates never mix. */
export type ExchangeRateProvider = {
    readonly id: string;
    fetchGbpEur(): Promise<ResultValue<ExchangeRateQuote, ExchangeRateFetchFailure>>;
};

export class FxUnavailableError extends AppError<typeof ErrorCode.FX_UNAVAILABLE> {
    override readonly name = "FxUnavailableError";

    constructor() {
        super(
            ErrorCode.FX_UNAVAILABLE,
            "Currency conversion is temporarily unavailable. Try again shortly.",
        );
    }
}

export type ExchangeRateSource = {
    currentRate(): Promise<ResultValue<ExchangeRateSnapshot, FxUnavailableError | DbError>>;
};

export type ExchangeRateServiceDependencies = {
    db: DB;
    provider: ExchangeRateProvider;
    clock: () => Date;
    logger: Logger;
    failureCooldownMs?: number;
};

export const DEFAULT_FX_FAILURE_COOLDOWN_MS = 60_000;

type RefreshOutcome = ResultValue<ExchangeRateSnapshot, "refresh_failed" | DbError>;

export function createExchangeRateService(
    deps: ExchangeRateServiceDependencies,
): ExchangeRateSource {
    const { db, provider, clock, logger } = deps;
    const failureCooldownMs = deps.failureCooldownMs ?? DEFAULT_FX_FAILURE_COOLDOWN_MS;
    const logContext = { provider: provider.id, pair: "GBP/EUR" };
    let inFlight: Promise<RefreshOutcome> | undefined;
    // Process-local and keyed by this service's single provider and pair. It only spares the
    // provider repeated calls after a failure; which rate is acceptable never depends on it.
    let coolingDownUntil = 0;

    function toSnapshot(row: ExchangeRateRow): ExchangeRateSnapshot | undefined {
        const rate = parsePositiveDecimal(row.rate);
        if (rate === undefined) {
            logger.error({ ...logContext }, "fx cached rate is not a positive decimal");
            return undefined;
        }
        return { rate, provider: row.provider, observedAt: row.observedAt };
    }

    async function refresh(now: Date): Promise<RefreshOutcome> {
        const fetched = await provider.fetchGbpEur();
        if (!fetched.ok) {
            const level = fetched.error.reason === "invalid_response" ? "error" : "warn";
            logger[level](
                { ...logContext, reason: fetched.error.reason, retryable: fetched.error.retryable },
                "fx refresh failed",
            );
            return Result.err("refresh_failed");
        }

        const { rate, observedAt } = fetched.value;
        if (!isAcceptableObservation(observedAt, now)) {
            logger.warn(
                {
                    ...logContext,
                    observedOn: utcDateText(observedAt),
                    ageDays: observationAgeDays(observedAt, now),
                },
                "fx refresh rejected: observation outside the accepted age",
            );
            return Result.err("refresh_failed");
        }

        const saved = await saveGbpEurRate(db, {
            rate: formatDecimal(rate),
            provider: provider.id,
            observedAt,
            retrievedAt: now,
        });
        if (!saved.ok) return saved;

        let stored = saved.value;
        if (stored === undefined) {
            const current = await findGbpEurRate(db, provider.id);
            if (!current.ok) return current;
            stored = current.value;
        }
        const snapshot = stored === undefined ? undefined : toSnapshot(stored);
        if (snapshot === undefined || !isAcceptableObservation(snapshot.observedAt, now)) {
            return Result.err("refresh_failed");
        }

        logger.info(
            {
                ...logContext,
                observedOn: utcDateText(snapshot.observedAt),
                rate: formatDecimal(snapshot.rate),
            },
            "fx refresh succeeded",
        );
        return Result.ok(snapshot);
    }

    async function refreshWithCooldown(now: Date): Promise<RefreshOutcome> {
        const outcome = await refresh(now);
        if (outcome.ok) coolingDownUntil = 0;
        else if (outcome.error === "refresh_failed") {
            coolingDownUntil = now.getTime() + failureCooldownMs;
        }
        return outcome;
    }

    function coalescedRefresh(now: Date) {
        inFlight ??= refreshWithCooldown(now).finally(() => {
            inFlight = undefined;
        });
        return inFlight;
    }

    function attemptRefresh(now: Date): Promise<RefreshOutcome> {
        if (now.getTime() < coolingDownUntil) {
            logger.info(
                { ...logContext, retryAfterMs: coolingDownUntil - now.getTime() },
                "fx refresh skipped during failure cooldown",
            );
            return Promise.resolve(Result.err("refresh_failed"));
        }
        return coalescedRefresh(now);
    }

    return {
        async currentRate() {
            const now = clock();
            const cached = await findGbpEurRate(db, provider.id);
            if (!cached.ok) return cached;

            const cachedSnapshot =
                cached.value === undefined ? undefined : toSnapshot(cached.value);
            const usable =
                cachedSnapshot !== undefined &&
                isAcceptableObservation(cachedSnapshot.observedAt, now)
                    ? cachedSnapshot
                    : undefined;

            if (
                usable !== undefined &&
                cached.value !== undefined &&
                !isDueForRefresh(cached.value.retrievedAt, now)
            ) {
                logger.debug({ ...logContext }, "fx cache hit");
                return Result.ok(usable);
            }

            logger.info(
                { ...logContext, cached: cached.value !== undefined, usable: usable !== undefined },
                "fx cache miss",
            );
            const refreshed = await attemptRefresh(now);
            if (refreshed.ok) return refreshed;
            if (refreshed.error !== "refresh_failed") return Result.err(refreshed.error);

            if (usable !== undefined) {
                logger.warn(
                    { ...logContext, observedOn: utcDateText(usable.observedAt) },
                    "fx using cached rate after failed refresh",
                );
                return Result.ok(usable);
            }
            logger.warn({ ...logContext }, "fx rate unavailable");
            return Result.err(new FxUnavailableError());
        },
    };
}
