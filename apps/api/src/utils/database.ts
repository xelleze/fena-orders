import { createDatabase } from "@orders/db";
import { env } from "./env";
import { logger } from "./logger";

const DEFAULT_POOL_MAX = 10;

export const database = createDatabase({
    connectionString: env.DATABASE_URL,
    maxConnections: env.DATABASE_POOL_MAX ?? DEFAULT_POOL_MAX,
    applicationName: "orders-api",
    onPoolError: (error) => logger.error({ err: error }, "database pool error"),
});
