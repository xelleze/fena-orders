import { createDatabase, type Database } from "@orders/db";
import { migrateDatabase } from "@orders/db/migrations";
import { applicationQueues, provisionQueues } from "@orders/queue";
import {
    API_DIRECTORY,
    freePort,
    requestShutdown,
    spawnService,
    waitForExit,
    waitForLog,
    type ServiceProcess,
} from "./processes";
import { createScratchDatabase } from "./test-database";

export type ApiProcess = {
    service: ServiceProcess;
    get: (path: string, init?: RequestInit) => Promise<Response>;
    post: (path: string, body: unknown, init?: RequestInit) => Promise<Response>;
    stop: () => Promise<void>;
};

export async function startApi(
    databaseUrl: string,
    extraEnv: Record<string, string> = {},
): Promise<ApiProcess> {
    const port = await freePort();
    const service = spawnService(API_DIRECTORY, "src/server.ts", {
        DATABASE_URL: databaseUrl,
        DATABASE_POOL_MAX: "2",
        CLIENT_URL: "http://localhost:3001",
        PORT: String(port),
        LOG_LEVEL: "info",
        NODE_ENV: "test",
        ...extraEnv,
    });
    await waitForLog(service, "api started");
    const baseUrl = `http://127.0.0.1:${port}`;

    return {
        service,
        get: (path, init) => fetch(`${baseUrl}${path}`, init),
        post: (path, body, init) =>
            fetch(`${baseUrl}${path}`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: typeof body === "string" ? body : JSON.stringify(body),
                ...init,
            }),
        stop: async () => {
            if (service.child.exitCode !== null) return;
            requestShutdown(service, "shutdown message");
            await waitForExit(service, 15_000);
        },
    };
}

export async function createMigratedDatabase(label: string): Promise<{
    connectionString: string;
    database: Database;
    drop: () => Promise<void>;
}> {
    const scratch = await createScratchDatabase(label);
    const database = createDatabase({
        connectionString: scratch.connectionString,
        maxConnections: 2,
        applicationName: "orders-test-fixtures",
    });
    await migrateDatabase(database.db);
    await provisionQueues({
        connectionString: scratch.connectionString,
        queues: applicationQueues,
    });
    return {
        connectionString: scratch.connectionString,
        database,
        drop: async () => {
            await database.close();
            await scratch.drop();
        },
    };
}
