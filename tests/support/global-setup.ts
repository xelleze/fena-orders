import { createDatabase } from "@orders/db";
import { migrateDatabase } from "@orders/db/migrations";
import { applicationQueues, provisionQueues } from "@orders/queue";
import { CREATE_TEST_FIXTURE_TABLE } from "./fixtures";
import { ensureTestDatabaseExists, TEST_DATABASE_URL } from "./test-database";

export default async function setup() {
    await ensureTestDatabaseExists(TEST_DATABASE_URL);

    const database = createDatabase({
        connectionString: TEST_DATABASE_URL,
        maxConnections: 1,
        applicationName: "orders-test-setup",
    });
    try {
        await migrateDatabase(database.db);
        await database.pool.query(CREATE_TEST_FIXTURE_TABLE);
    } finally {
        await database.close();
    }

    await provisionQueues({ connectionString: TEST_DATABASE_URL, queues: applicationQueues });
}
