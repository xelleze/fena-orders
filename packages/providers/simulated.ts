import type { ExchangeRateProvider } from "@orders/application/exchange-rates";
import { parsePositiveDecimal } from "@orders/domain/decimal";
import { startOfUtcDay } from "@orders/domain/fx";
import { Result } from "@orders/errors";

export const SIMULATED_PROVIDER_ID = "simulated";
const DEFAULT_SIMULATED_RATE = "1.15";

/** Offline and deterministic: the fixed rate is reported as observed today, so it never ages out. */
export function createSimulatedProvider(options: {
    rate?: string | undefined;
    clock: () => Date;
}): ExchangeRateProvider {
    const rate = parsePositiveDecimal(options.rate ?? DEFAULT_SIMULATED_RATE);
    if (rate === undefined) {
        throw new RangeError("The simulated exchange rate must be a positive decimal");
    }

    return {
        id: SIMULATED_PROVIDER_ID,
        fetchGbpEur: () =>
            Promise.resolve(Result.ok({ rate, observedAt: startOfUtcDay(options.clock()) })),
    };
}
