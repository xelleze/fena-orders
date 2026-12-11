import {
    createExchangeRateService,
    type ExchangeRateFetchFailure,
    type ExchangeRateProvider,
    type ExchangeRateQuote,
} from "@orders/application/exchange-rates";
import type { Logger } from "@orders/application/logger";
import type { Database } from "@orders/db";
import { findGbpEurRate, saveGbpEurRate } from "@orders/db/queries/exchange-rates";
import { exchangeRates } from "@orders/db/schema";
import { formatDecimal, parseDecimal } from "@orders/domain/decimal";
import { convertMinorUnits } from "@orders/domain/fx";
import { Result, type ResultValue } from "@orders/errors";
import { createFrankfurterProvider } from "@orders/providers/frankfurter";
import { createSimulatedProvider } from "@orders/providers/simulated";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMigratedDatabase } from "../support/api";
import { uniqueSuffix } from "../support/business";

type Fetched = ResultValue<ExchangeRateQuote, ExchangeRateFetchFailure>;
type LogEntry = { level: string; message: string; details: Record<string, unknown> };

const SECOND = 1000;
const HOUR = 60 * 60 * SECOND;
const COOLDOWN = 60 * SECOND;

function quote(rate: string, observedOn: string): Fetched {
    const parsed = parseDecimal(rate);
    if (parsed === undefined) throw new Error(`bad rate ${rate}`);
    return Result.ok({ rate: parsed, observedAt: new Date(`${observedOn}T00:00:00Z`) });
}

const temporaryFailure: Fetched = Result.err({ reason: "timeout", retryable: true });
const tenAm = () => new Date("2026-12-11T10:00:00Z");

function frankfurterReturning(rateText: string): ExchangeRateProvider {
    const body = `{"date":"2026-12-11","base":"GBP","quote":"EUR","rate":${rateText}}`;
    const frankfurter = createFrankfurterProvider({
        clock: tenAm,
        fetch: () => Promise.resolve(new Response(body, { headers: { "content-type": "application/json" } })),
    });
    return { ...frankfurter, id: `test-${uniqueSuffix()}` };
}

function scriptedProvider(responses: (Fetched | (() => Promise<Fetched>))[]) {
    const id = `test-${uniqueSuffix()}`;
    let calls = 0;
    const provider: ExchangeRateProvider = {
        id,
        fetchGbpEur: () => {
            const next = responses[Math.min(calls, responses.length - 1)];
            calls += 1;
            if (next === undefined) throw new Error("no scripted response");
            return typeof next === "function" ? next() : Promise.resolve(next);
        },
    };
    return { provider, calls: () => calls };
}

function recordingLogger() {
    const entries: LogEntry[] = [];
    const log =
        (level: string) =>
        (details: Record<string, unknown>, message: string): void => {
            entries.push({ level, message, details });
        };
    const logger: Logger = { debug: log("debug"), info: log("info"), warn: log("warn"), error: log("error") };
    return { logger, entries };
}

describe("exchange rate cache", () => {
    let fixtures: Awaited<ReturnType<typeof createMigratedDatabase>>;
    let database: Database;

    beforeAll(async () => {
        fixtures = await createMigratedDatabase("fx_cache");
        database = fixtures.database;
    });

    afterAll(async () => {
        await fixtures?.drop();
    });

    function service(
        provider: ExchangeRateProvider,
        clock: () => Date,
        logger = recordingLogger().logger,
        failureCooldownMs?: number,
    ) {
        return createExchangeRateService({
            db: database.db,
            provider,
            clock,
            logger,
            ...(failureCooldownMs === undefined ? {} : { failureCooldownMs }),
        });
    }

    async function storedRow(provider: string) {
        const row = await findGbpEurRate(database.db, provider);
        if (!row.ok) throw row.error;
        return row.value;
    }

    async function roundTrip(rateText: string) {
        const provider = frankfurterReturning(rateText);
        expect(Number(rateText).toString()).not.toBe(rateText);
        const fetched = await service(provider, tenAm).currentRate();
        expect(fetched.ok).toBe(true);

        expect((await storedRow(provider.id))?.rate).toBe(rateText);
        const unreachable: ExchangeRateProvider = {
            id: provider.id,
            fetchGbpEur: () => {
                throw new Error("the cached rate should have been used");
            },
        };
        const cached = await service(unreachable, tenAm).currentRate();
        if (!cached.ok) throw new Error("expected the cached rate");
        expect(formatDecimal(cached.value.rate)).toBe(rateText);
        return cached.value.rate;
    }

    it("fetches on a miss, persists the observation and serves hits until six hours have passed", async () => {
        const { provider, calls } = scriptedProvider([quote("1.15", "2026-12-11"), quote("1.16", "2026-12-11")]);
        const { logger, entries } = recordingLogger();
        let now = new Date("2026-12-11T08:00:00Z");
        const rates = service(provider, () => now, logger);

        const first = await rates.currentRate();
        expect(first.ok && first.value).toEqual({
            rate: { units: 115n, scale: 2 },
            provider: provider.id,
            observedAt: new Date("2026-12-11T00:00:00Z"),
        });
        expect(await storedRow(provider.id)).toEqual({
            rate: "1.15",
            provider: provider.id,
            observedAt: new Date("2026-12-11T00:00:00Z"),
            retrievedAt: new Date("2026-12-11T08:00:00Z"),
        });

        now = new Date(now.getTime() + 6 * HOUR - 1);
        const hit = await rates.currentRate();
        expect(hit.ok && hit.value.rate).toEqual({ units: 115n, scale: 2 });
        expect(calls()).toBe(1);

        now = new Date("2026-12-11T14:00:00Z");
        const refreshed = await rates.currentRate();
        expect(refreshed.ok && refreshed.value.rate).toEqual({ units: 116n, scale: 2 });
        expect(calls()).toBe(2);
        expect((await storedRow(provider.id))?.retrievedAt).toEqual(now);

        expect(entries.map((entry) => entry.message)).toEqual([
            "fx cache miss",
            "fx refresh succeeded",
            "fx cache hit",
            "fx cache miss",
            "fx refresh succeeded",
        ]);
    });

    it("keeps the cached rate after a failed refresh without extending its freshness", async () => {
        const { provider, calls } = scriptedProvider([quote("1.15", "2026-12-10"), temporaryFailure]);
        const { logger, entries } = recordingLogger();
        let now = new Date("2026-12-10T09:00:00Z");
        const rates = service(provider, () => now, logger);
        await rates.currentRate();

        now = new Date("2026-12-10T15:00:00Z");
        const fallback = await rates.currentRate();
        expect(fallback.ok && fallback.value.rate).toEqual({ units: 115n, scale: 2 });
        expect((await storedRow(provider.id))?.retrievedAt).toEqual(new Date("2026-12-10T09:00:00Z"));

        expect(calls()).toBe(2);
        expect(entries.filter((entry) => entry.message === "fx refresh failed")).toEqual([
            expect.objectContaining({
                level: "warn",
                details: expect.objectContaining({ reason: "timeout", retryable: true }),
            }),
        ]);
        expect(entries.map((entry) => entry.message)).toContain("fx using cached rate after failed refresh");
    });

    describe("failure cooldown", () => {
        it("skips the provider during the cooldown while serving the acceptable cached rate", async () => {
            const { provider, calls } = scriptedProvider([quote("1.15", "2026-12-10"), temporaryFailure]);
            const { logger, entries } = recordingLogger();
            let now = new Date("2026-12-10T09:00:00Z");
            const rates = service(provider, () => now, logger);
            await rates.currentRate();

            now = new Date("2026-12-10T15:00:00Z");
            await rates.currentRate();
            expect(calls()).toBe(2);

            for (const offset of [0, 1, COOLDOWN - 1]) {
                now = new Date(Date.parse("2026-12-10T15:00:00Z") + offset);
                const during = await rates.currentRate();
                expect(during.ok && during.value.rate).toEqual({ units: 115n, scale: 2 });
            }
            expect(calls()).toBe(2);
            expect((await storedRow(provider.id))?.retrievedAt).toEqual(new Date("2026-12-10T09:00:00Z"));
            expect(entries).toContainEqual(
                expect.objectContaining({
                    message: "fx refresh skipped during failure cooldown",
                    details: expect.objectContaining({ retryAfterMs: 1 }),
                }),
            );
        });

        it("retries once the cooldown has expired and a success stores the new rate", async () => {
            const { provider, calls } = scriptedProvider([
                quote("1.15", "2026-12-10"),
                temporaryFailure,
                temporaryFailure,
                quote("1.16", "2026-12-10"),
            ]);
            let now = new Date("2026-12-10T09:00:00Z");
            const rates = service(provider, () => now);
            await rates.currentRate();

            const failedAt = Date.parse("2026-12-10T15:00:00Z");
            now = new Date(failedAt);
            await rates.currentRate();
            now = new Date(failedAt + COOLDOWN);
            await rates.currentRate();
            expect(calls()).toBe(3);

            now = new Date(failedAt + COOLDOWN + COOLDOWN - 1);
            await rates.currentRate();
            expect(calls()).toBe(3);

            now = new Date(failedAt + 2 * COOLDOWN);
            const recovered = await rates.currentRate();
            expect(calls()).toBe(4);
            expect(recovered.ok && recovered.value.rate).toEqual({ units: 116n, scale: 2 });
            expect((await storedRow(provider.id))?.retrievedAt).toEqual(now);
        });

        it("never makes an unacceptable cached rate usable during the cooldown", async () => {
            const { provider, calls } = scriptedProvider([
                quote("1.15", "2026-12-01"),
                Result.err({ reason: "invalid_response", retryable: false }),
            ]);
            let now = new Date("2026-12-01T10:00:00Z");
            const rates = service(provider, () => now);
            await rates.currentRate();

            now = new Date("2026-12-09T00:00:00Z");
            const stale = await rates.currentRate();
            now = new Date("2026-12-09T00:00:30Z");
            const stillStale = await rates.currentRate();

            expect(calls()).toBe(2);
            for (const result of [stale, stillStale]) {
                expect(!result.ok && result.error.code).toBe("FX_UNAVAILABLE");
            }
        });

        it("starts after a provider observation that is too old to accept", async () => {
            const { provider, calls } = scriptedProvider([quote("1.15", "2026-12-03"), quote("1.16", "2026-12-11")]);
            let now = new Date("2026-12-11T10:00:00Z");
            const rates = service(provider, () => now);

            expect((await rates.currentRate()).ok).toBe(false);
            now = new Date(now.getTime() + COOLDOWN - 1);
            expect((await rates.currentRate()).ok).toBe(false);
            expect(calls()).toBe(1);

            now = new Date(now.getTime() + 1);
            const recovered = await rates.currentRate();
            expect(recovered.ok && recovered.value.rate).toEqual({ units: 116n, scale: 2 });
            expect(calls()).toBe(2);
        });

        it("is scoped to one provider and can be disabled", async () => {
            const failing = scriptedProvider([temporaryFailure]);
            const healthy = scriptedProvider([quote("1.15", "2026-12-11")]);
            const rates = service(failing.provider, tenAm);
            expect((await rates.currentRate()).ok).toBe(false);
            expect((await service(healthy.provider, tenAm).currentRate()).ok).toBe(true);

            const uncooled = service(failing.provider, tenAm, recordingLogger().logger, 0);
            await uncooled.currentRate();
            await uncooled.currentRate();
            expect(failing.calls()).toBe(3);
        });
    });

    it("accepts a cached observation up to seven calendar days old and refuses it after that", async () => {
        const { provider } = scriptedProvider([quote("1.15", "2026-12-01"), temporaryFailure]);
        let now = new Date("2026-12-01T10:00:00Z");
        const rates = service(provider, () => now);
        await rates.currentRate();

        now = new Date("2026-12-08T23:59:59Z");
        expect((await rates.currentRate()).ok).toBe(true);

        now = new Date("2026-12-09T00:00:00Z");
        const stale = await rates.currentRate();
        expect(stale.ok).toBe(false);
        expect(!stale.ok && stale.error.code).toBe("FX_UNAVAILABLE");
    });

    it("rejects a freshly retrieved observation older than seven days instead of storing it", async () => {
        const { provider } = scriptedProvider([quote("1.15", "2026-12-03")]);
        const { logger, entries } = recordingLogger();
        const rates = service(provider, () => new Date("2026-12-11T10:00:00Z"), logger);

        const result = await rates.currentRate();

        expect(!result.ok && result.error.code).toBe("FX_UNAVAILABLE");
        expect(await storedRow(provider.id)).toBeUndefined();
        expect(entries).toContainEqual(
            expect.objectContaining({
                message: "fx refresh rejected: observation outside the accepted age",
                details: expect.objectContaining({ ageDays: 8 }),
            }),
        );
    });

    it("reports a typed unavailability when there is no cache and the provider fails", async () => {
        const { provider } = scriptedProvider([Result.err({ reason: "invalid_response", retryable: false })]);
        const { logger, entries } = recordingLogger();
        const result = await service(provider, () => new Date("2026-12-11T10:00:00Z"), logger).currentRate();

        expect(!result.ok && result.error.toApiError()).toEqual({
            code: "FX_UNAVAILABLE",
            message: "Currency conversion is temporarily unavailable. Try again shortly.",
        });
        expect(entries).toContainEqual(
            expect.objectContaining({
                level: "error",
                message: "fx refresh failed",
                details: expect.objectContaining({ reason: "invalid_response" }),
            }),
        );
    });

    it("never lets an older observation overwrite a newer one", async () => {
        const provider = `test-${uniqueSuffix()}`;
        const newer = {
            rate: "1.17",
            provider,
            observedAt: new Date("2026-12-11T00:00:00Z"),
            retrievedAt: new Date("2026-12-11T08:00:00Z"),
        };
        const older = {
            rate: "1.12",
            provider,
            observedAt: new Date("2026-12-10T00:00:00Z"),
            retrievedAt: new Date("2026-12-11T09:00:00Z"),
        };

        const saved = await saveGbpEurRate(database.db, newer);
        const lost = await saveGbpEurRate(database.db, older);

        expect(saved.ok && saved.value).toEqual(newer);
        expect(lost.ok && lost.value).toBeUndefined();
        expect(await storedRow(provider)).toEqual(newer);
    });

    it("keeps the newest observation when separate processes refresh concurrently", async () => {
        const { promise: slowGate, resolve: releaseSlow } = Promise.withResolvers<void>();
        const id = `test-${uniqueSuffix()}`;
        const slow: ExchangeRateProvider = {
            id,
            fetchGbpEur: async () => {
                await slowGate;
                return quote("1.12", "2026-12-10");
            },
        };
        const fast: ExchangeRateProvider = { id, fetchGbpEur: () => Promise.resolve(quote("1.17", "2026-12-11")) };

        const slowResult = service(slow, tenAm).currentRate();
        const fastResult = await service(fast, tenAm).currentRate();
        releaseSlow();

        expect(fastResult.ok && fastResult.value.rate).toEqual({ units: 117n, scale: 2 });
        const late = await slowResult;
        expect(late.ok && late.value.rate).toEqual({ units: 117n, scale: 2 });
        expect((await storedRow(id))?.rate).toBe("1.17");
    });

    it("coalesces concurrent refreshes within one process", async () => {
        const { provider, calls } = scriptedProvider([
            () =>
                new Promise((resolve) => {
                    setTimeout(() => resolve(quote("1.15", "2026-12-11")), 50);
                }),
        ]);
        const rates = service(provider, () => new Date("2026-12-11T10:00:00Z"));

        const results = await Promise.all([rates.currentRate(), rates.currentRate(), rates.currentRate()]);

        expect(results.every((result) => result.ok)).toBe(true);
        expect(calls()).toBe(1);
    });

    it("stores simulated and live rates in separate rows", async () => {
        const live = scriptedProvider([quote("1.199", "2026-12-11")]);
        await service(createSimulatedProvider({ clock: tenAm }), tenAm).currentRate();
        await service(live.provider, tenAm).currentRate();

        const rows = await database.db
            .select({ provider: exchangeRates.provider, rate: exchangeRates.rate })
            .from(exchangeRates)
            .where(eq(exchangeRates.provider, "simulated"));
        expect(rows).toEqual([{ provider: "simulated", rate: "1.15" }]);
        expect((await storedRow(live.provider.id))?.rate).toBe("1.199");
    });

    it("ignores a corrupt cached rate and refreshes", async () => {
        const { provider, calls } = scriptedProvider([quote("1.15", "2026-12-11")]);
        await database.db.insert(exchangeRates).values({
            baseCurrency: "GBP",
            quoteCurrency: "EUR",
            rate: "1e-1000",
            provider: provider.id,
            observedAt: new Date("2026-12-11T00:00:00Z"),
            retrievedAt: new Date("2026-12-11T09:00:00Z"),
        });
        const result = await service(provider, () => new Date("2026-12-11T10:00:00Z")).currentRate();

        expect(calls()).toBe(1);
        expect(result.ok && result.value.rate).toEqual({ units: 115n, scale: 2 });
    });

    describe("exact rate persistence", () => {
        const FORWARD_RATE = `1.24${"9".repeat(46)}`;
        const REVERSE_RATE = `1.6${"0".repeat(46)}1`;

        it("declares unconstrained numeric columns for every stored rate", async () => {
            const columns = await database.db.execute<{
                table_name: string;
                column_name: string;
                data_type: string;
                numeric_precision: number | null;
                numeric_scale: number | null;
            }>(sql`
                SELECT table_name, column_name, data_type, numeric_precision, numeric_scale
                FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND (table_name, column_name) IN (('exchange_rates', 'rate'), ('order_items', 'exchange_rate'))
                ORDER BY table_name
            `);
            expect(columns.rows).toEqual([
                {
                    table_name: "exchange_rates",
                    column_name: "rate",
                    data_type: "numeric",
                    numeric_precision: null,
                    numeric_scale: null,
                },
                {
                    table_name: "order_items",
                    column_name: "exchange_rate",
                    data_type: "numeric",
                    numeric_precision: null,
                    numeric_scale: null,
                },
            ]);
        });

        it("keeps a 49-digit rate exact from the provider body through PostgreSQL to a GBP→EUR rounding boundary", async () => {
            const rate = await roundTrip(FORWARD_RATE);
            expect(convertMinorUnits(2n, rate, "GBP_TO_EUR")).toBe(2n);
            expect(convertMinorUnits(2n, { units: 125n, scale: 2 }, "GBP_TO_EUR")).toBe(3n);
            expect(convertMinorUnits(10n ** 15n, rate, "GBP_TO_EUR")).toBe(1_250_000_000_000_000n);
        });

        it("keeps a 49-digit rate exact through PostgreSQL to a EUR→GBP rounding boundary", async () => {
            const rate = await roundTrip(REVERSE_RATE);
            expect(convertMinorUnits(4n, rate, "EUR_TO_GBP")).toBe(2n);
            expect(convertMinorUnits(4n, { units: 16n, scale: 1 }, "EUR_TO_GBP")).toBe(3n);
        });

        it("accepts 64 significant digits and refuses more rather than rounding them", async () => {
            const longest = `1.${"1".repeat(63)}`;
            await roundTrip(longest);

            const tooLong = frankfurterReturning(`1.${"1".repeat(64)}`);
            const refused = await service(tooLong, tenAm).currentRate();
            expect(!refused.ok && refused.error.code).toBe("FX_UNAVAILABLE");
            expect(await storedRow(tooLong.id)).toBeUndefined();
        });
    });
});
