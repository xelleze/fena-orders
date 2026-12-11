import {
    DEFAULT_FX_FAILURE_COOLDOWN_MS,
    createExchangeRateService,
} from "@orders/application/exchange-rates";
import { createFrankfurterProvider } from "@orders/providers/frankfurter";
import { createSimulatedProvider } from "@orders/providers/simulated";
import { database } from "./database";
import { env } from "./env";
import { logger } from "./logger";

const clock = () => new Date();

// Live mode is opt-in and never falls back to the simulated rate, so a configured live
// deployment cannot silently price orders with a made-up rate.
const provider =
    env.FX_PROVIDER === "frankfurter"
        ? createFrankfurterProvider({ baseUrl: env.FRANKFURTER_BASE_URL, clock })
        : createSimulatedProvider({ rate: env.FX_SIMULATED_RATE, clock });

logger.info({ provider: provider.id }, "fx provider selected");

export const exchangeRates = createExchangeRateService({
    db: database.db,
    provider,
    clock,
    logger: logger.child({ component: "fx" }),
    failureCooldownMs:
        env.FX_FAILURE_COOLDOWN_SECONDS === undefined
            ? DEFAULT_FX_FAILURE_COOLDOWN_MS
            : env.FX_FAILURE_COOLDOWN_SECONDS * 1000,
});
