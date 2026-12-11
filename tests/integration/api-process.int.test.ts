import { createDatabase, type Database } from "@orders/db";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
    API_DIRECTORY,
    freePort,
    killIfRunning,
    requestShutdown,
    SHUTDOWN_METHODS,
    spawnService,
    waitForExit,
    waitForLog,
    type ServiceProcess,
} from "../support/processes";
import { countConnections, TEST_DATABASE_URL } from "../support/test-database";
import { waitFor } from "../support/wait";

const API_APPLICATION_NAME = "orders-api";

const [GRACEFUL_SHUTDOWN = "SIGTERM"] = SHUTDOWN_METHODS;

function startApi(port: number, env: Record<string, string>) {
    return spawnService(API_DIRECTORY, "src/server.ts", {
        DATABASE_URL: TEST_DATABASE_URL,
        DATABASE_POOL_MAX: "2",
        CLIENT_URL: "http://localhost:3001",
        PORT: String(port),
        LOG_LEVEL: "info",
        ...env,
    });
}

async function traceReceiver() {
    const received: { url: string | undefined; headers: IncomingHttpHeaders; bytes: number }[] = [];
    const server = createServer((request, response) => {
        let bytes = 0;
        request.on("data", (chunk: Buffer) => {
            bytes += chunk.length;
        });
        request.on("end", () => {
            received.push({ url: request.url, headers: request.headers, bytes });
            response.writeHead(200, { "content-type": "application/json" }).end("{}");
        });
    });
    const port = await freePort();
    const { promise: listening, resolve } = Promise.withResolvers<void>();
    server.listen(port, "127.0.0.1", resolve);
    await listening;
    return {
        url: `http://127.0.0.1:${port}/v1/traces`,
        received,
        close: () =>
            new Promise<void>((done) => {
                server.close(() => done());
            }),
    };
}

describe("api process", () => {
    let database: Database;
    let api: ServiceProcess | undefined;

    beforeAll(() => {
        database = createDatabase({
            connectionString: TEST_DATABASE_URL,
            maxConnections: 1,
            applicationName: "orders-test-app",
        });
    });

    afterEach(() => {
        killIfRunning(api);
        api = undefined;
    });

    afterAll(async () => {
        await database.close();
    });

    it("starts in production mode without any telemetry credentials and exports nothing", async () => {
        const port = await freePort();
        api = startApi(port, { NODE_ENV: "production" });
        await waitForLog(api, "api started");

        const response = await fetch(`http://127.0.0.1:${port}/health`);
        expect(response.status).toBe(200);
        expect(response.headers.get("x-trace-id")).toMatch(/^[0-9a-f]{32}$/u);
        expect(api.logs).toContainEqual(expect.objectContaining({ msg: "api started", traceExporter: "none" }));

        requestShutdown(api, GRACEFUL_SHUTDOWN);
        expect(await waitForExit(api, 15_000)).toMatchObject({ code: 0 });
    });

    it.each([
        ["no token", { TRACE_EXPORTER: "axiom" }, "AXIOM_TOKEN"],
        ["an unknown exporter", { TRACE_EXPORTER: "otlp", AXIOM_TOKEN: "s3cret-token" }, "TRACE_EXPORTER"],
    ])("refuses to start with trace export enabled and %s", async (_, env, variable) => {
        api = startApi(await freePort(), { NODE_ENV: "production", ...env });
        const { code } = await waitForExit(api, 15_000);
        const output = api.stderr.join("") + JSON.stringify(api.logs);

        expect(code).toBe(1);
        expect(output).toContain(variable);
        expect(output).not.toContain("s3cret-token");
        expect(api.logs.map((line) => line.msg)).not.toContain("api started");
    });

    it("exports spans to the configured endpoint when enabled, without logging the token", async () => {
        const receiver = await traceReceiver();
        try {
            const port = await freePort();
            api = startApi(port, {
                NODE_ENV: "production",
                TRACE_EXPORTER: "axiom",
                AXIOM_TOKEN: "s3cret-token",
                AXIOM_TRACES_URL: receiver.url,
            });
            await waitForLog(api, "api started");
            expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);

            requestShutdown(api, GRACEFUL_SHUTDOWN);
            expect(await waitForExit(api, 15_000)).toMatchObject({ code: 0 });

            expect(receiver.received.length).toBeGreaterThan(0);
            expect(receiver.received[0]).toMatchObject({
                url: "/v1/traces",
                headers: expect.objectContaining({
                    authorization: "Bearer s3cret-token",
                    "x-axiom-dataset": "orders-api",
                }),
            });
            expect(receiver.received[0]?.bytes).toBeGreaterThan(0);
            expect(api.stderr.join("") + JSON.stringify(api.logs)).not.toContain("s3cret-token");
        } finally {
            await receiver.close();
        }
    });

    it.each(SHUTDOWN_METHODS)(
        "serves health checks, then shuts down on %s without leaking connections",
        async (method) => {
            const port = await freePort();
            api = spawnService(API_DIRECTORY, "src/server.ts", {
                DATABASE_URL: TEST_DATABASE_URL,
                DATABASE_POOL_MAX: "2",
                CLIENT_URL: "http://localhost:3001",
                PORT: String(port),
                LOG_LEVEL: "info",
                NODE_ENV: "test",
            });
            await waitForLog(api, "api started");

            const response = await fetch(`http://127.0.0.1:${port}/health`);
            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ status: "ok" });
            expect(response.headers.get("x-trace-id")).toMatch(/^[0-9a-f]{32}$/u);
            expect(await countConnections(database.pool, API_APPLICATION_NAME)).toBeGreaterThan(0);

            requestShutdown(api, method);
            const { code, signal } = await waitForExit(api, 15_000);

            expect({ code, signal }).toEqual({ code: 0, signal: null });
            expect(api.logs).toContainEqual(expect.objectContaining({ msg: "api stopping", reason: method }));
            expect(api.logs.map((line) => line.msg)).toContain("api stopped");
            await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
            await waitFor(async () => (await countConnections(database.pool, API_APPLICATION_NAME)) === 0, {
                description: "the API's connections to close",
            });
        },
    );
});
