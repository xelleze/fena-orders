import type {
    ExchangeRateFetchFailure,
    ExchangeRateProvider,
    ExchangeRateQuote,
} from "@orders/application/exchange-rates";
import { parsePositiveDecimal } from "@orders/domain/decimal";
import { startOfUtcDay } from "@orders/domain/fx";
import { Result, type ResultValue } from "@orders/errors";
import { type } from "arktype";

const FRANKFURTER_PROVIDER_ID = "frankfurter";
const DEFAULT_FRANKFURTER_BASE_URL = "https://api.frankfurter.dev";
const FRANKFURTER_TIMEOUT_MS = 5_000;

const MAX_BODY_CHARACTERS = 4_096;

const RateResponse = type({
    date: /^\d{4}-\d{2}-\d{2}$/u,
    base: "'GBP'",
    quote: "'EUR'",
    rate: "number > 0",
});

export type FrankfurterOptions = {
    baseUrl?: string | undefined;
    fetch?: typeof globalThis.fetch;
    clock: () => Date;
    timeoutMs?: number;
};

type Fetched = ResultValue<ExchangeRateQuote, ExchangeRateFetchFailure>;

const failure = (reason: ExchangeRateFetchFailure["reason"], retryable: boolean): Fetched =>
    Result.err({ reason, retryable });

function parseObservationDate(text: string) {
    const date = new Date(`${text}T00:00:00.000Z`);
    return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text
        ? undefined
        : date;
}

/** Captures the rate's literal JSON text, because a binary double cannot hold every decimal. */
function parseBody(body: string): { data: unknown; rateText: string | undefined } | undefined {
    const rateTexts = new WeakMap<object, string>();
    try {
        const data: unknown = JSON.parse(
            body,
            function captureRate(
                this: unknown,
                key,
                value: unknown,
                context?: { source?: string },
            ) {
                if (
                    key === "rate" &&
                    typeof value === "number" &&
                    typeof this === "object" &&
                    this !== null
                ) {
                    rateTexts.set(this, context?.source ?? String(value));
                }
                return value;
            },
        );
        const rateText =
            typeof data === "object" && data !== null ? rateTexts.get(data) : undefined;
        return { data, rateText };
    } catch {
        return undefined;
    }
}

export function interpretFrankfurterBody(body: string, now: Date): Fetched {
    if (body.length > MAX_BODY_CHARACTERS) return failure("invalid_response", false);
    const parsed = parseBody(body);
    if (parsed === undefined) return failure("invalid_response", false);

    const response = RateResponse(parsed.data);
    if (response instanceof type.errors || parsed.rateText === undefined) {
        return failure("invalid_response", false);
    }

    const rate = parsePositiveDecimal(parsed.rateText);
    const observedAt = parseObservationDate(response.date);
    if (rate === undefined || observedAt === undefined) {
        return failure("invalid_response", false);
    }
    if (observedAt.getTime() > startOfUtcDay(now).getTime())
        return failure("invalid_response", false);

    return Result.ok({ rate, observedAt });
}

function isTimeout(error: unknown) {
    return error instanceof DOMException && error.name === "TimeoutError";
}

export function createFrankfurterProvider(options: FrankfurterOptions): ExchangeRateProvider {
    const fetchImpl = options.fetch ?? globalThis.fetch;
    const url = new URL("/v2/rate/GBP/EUR", options.baseUrl ?? DEFAULT_FRANKFURTER_BASE_URL);
    const timeoutMs = options.timeoutMs ?? FRANKFURTER_TIMEOUT_MS;

    return {
        id: FRANKFURTER_PROVIDER_ID,
        async fetchGbpEur() {
            const signal = AbortSignal.timeout(timeoutMs);
            let body: string;
            try {
                const response = await fetchImpl(url, {
                    headers: { accept: "application/json" },
                    redirect: "error",
                    signal,
                });
                if (!response.ok) {
                    const retryable = response.status === 429 || response.status >= 500;
                    await response.body?.cancel();
                    return failure("http_status", retryable);
                }
                body = await response.text();
            } catch (error) {
                return isTimeout(error) || signal.aborted
                    ? failure("timeout", true)
                    : failure("network", true);
            }
            return interpretFrankfurterBody(body, options.clock());
        },
    };
}
