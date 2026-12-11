import type { Decimal } from "./decimal";
import { divideHalfUp } from "./money";
import type { Currency } from "./reference";

export type FxDirection = "GBP_TO_EUR" | "EUR_TO_GBP";

/** One GBP/EUR observation. Its canonical rate converts in both directions, so no rounded reciprocal exists. */
export type ExchangeRateSnapshot = {
    readonly rate: Decimal;
    readonly provider: string;
    readonly observedAt: Date;
};

export const FX_REFRESH_AFTER_MS = 6 * 60 * 60 * 1000;
export const FX_MAX_OBSERVATION_AGE_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

export function fxDirection(from: Currency, to: Currency): FxDirection {
    return from === "GBP" && to === "EUR" ? "GBP_TO_EUR" : "EUR_TO_GBP";
}

export function convertMinorUnits(amountMinor: bigint, rate: Decimal, direction: FxDirection) {
    const scaleFactor = 10n ** BigInt(rate.scale);
    return direction === "GBP_TO_EUR"
        ? divideHalfUp(amountMinor * rate.units, scaleFactor)
        : divideHalfUp(amountMinor * scaleFactor, rate.units);
}

export function startOfUtcDay(instant: Date) {
    return new Date(
        Date.UTC(instant.getUTCFullYear(), instant.getUTCMonth(), instant.getUTCDate()),
    );
}

export function utcDateText(instant: Date) {
    return instant.toISOString().slice(0, 10);
}

/** Whole UTC calendar days from the observation date to today; negative means a future observation. */
export function observationAgeDays(observedAt: Date, now: Date) {
    return Math.round(
        (startOfUtcDay(now).getTime() - startOfUtcDay(observedAt).getTime()) / DAY_MS,
    );
}

export function isAcceptableObservation(observedAt: Date, now: Date) {
    const age = observationAgeDays(observedAt, now);
    return age >= 0 && age <= FX_MAX_OBSERVATION_AGE_DAYS;
}

export function isDueForRefresh(retrievedAt: Date, now: Date) {
    return now.getTime() - retrievedAt.getTime() >= FX_REFRESH_AFTER_MS;
}
