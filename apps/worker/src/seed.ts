import { createDatabase } from "@orders/db";
import { applySeed, planSeed, readSeedSource, SYNTHETIC_SEED_DIRECTORY } from "@orders/db/seed";
import { createLogger } from "@orders/telemetry";

const APPLICATION_NAME = "orders-seeder";

const logger = createLogger({ service: APPLICATION_NAME });

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
    logger.fatal("DATABASE_URL is not set");
    process.exit(1);
}

const directory = process.env.SEED_DATA_DIR ?? SYNTHETIC_SEED_DIRECTORY;
const synthetic = directory === SYNTHETIC_SEED_DIRECTORY;

const plan = planSeed(await readSeedSource(directory));
if (!plan.ok) {
    logger.fatal({ directory, problems: plan.error }, "seed data rejected; nothing was written");
    process.exit(1);
}

const database = createDatabase({
    connectionString,
    maxConnections: 1,
    applicationName: APPLICATION_NAME,
});
try {
    const result = await applySeed(database.db, plan.value);
    if (result.ok) {
        logger.info({ directory, synthetic, ...result.value }, "seed applied");
    } else {
        const detail = Array.isArray(result.error)
            ? { problems: result.error }
            : { err: result.error };
        logger.fatal({ directory, ...detail }, "seed failed; nothing was written");
        process.exitCode = 1;
    }
} finally {
    await database.close();
}
