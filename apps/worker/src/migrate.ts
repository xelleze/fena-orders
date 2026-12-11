import { createDatabase } from "@orders/db";
import { migrateDatabase } from "@orders/db/migrations";
import { applicationQueues, provisionQueues } from "@orders/queue";
import { createLogger } from "@orders/telemetry";

const APPLICATION_NAME = "orders-migrator";

const logger = createLogger({ service: APPLICATION_NAME });

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
    logger.fatal("DATABASE_URL is not set");
    process.exit(1);
}

async function migrateSchema(url: string) {
    const database = createDatabase({
        connectionString: url,
        maxConnections: 1,
        applicationName: APPLICATION_NAME,
    });
    try {
        await migrateDatabase(database.db);
    } finally {
        await database.close();
    }
}

try {
    await migrateSchema(connectionString);
    logger.info("database migrations applied");
    await provisionQueues({ connectionString, queues: applicationQueues });
    logger.info({ queues: applicationQueues.map((queue) => queue.name) }, "queues provisioned");
} catch (error) {
    logger.fatal({ err: error }, "migration failed");
    process.exitCode = 1;
}
