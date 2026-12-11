import { defineConfig, devices } from "@playwright/test";
import {
    API_DIRECTORY,
    API_PORT,
    API_URL,
    E2E_DATABASE_URL,
    WEB_DIRECTORY,
    WEB_PORT,
    WEB_URL,
    WORKER_DIRECTORY,
} from "./e2e/support/environment";

const backendEnv = {
    DATABASE_URL: E2E_DATABASE_URL,
    TZ: "UTC",
    NODE_ENV: "test",
    LOG_LEVEL: "warn",
    TRACE_EXPORTER: "none",
};

export default defineConfig({
    testDir: "./e2e",
    fullyParallel: false,
    workers: 1,
    forbidOnly: Boolean(process.env.CI),
    retries: 0,
    timeout: 60_000,
    expect: { timeout: 10_000 },
    reporter: process.env.CI ? [["github"], ["list"]] : "list",
    outputDir: "./e2e/.results",
    use: {
        baseURL: WEB_URL,
        trace: "retain-on-failure",
        screenshot: "only-on-failure",
    },
    projects: [
        { name: "desktop", use: { ...devices["Desktop Chrome"] } },
        { name: "mobile", use: { ...devices["Pixel 7"] } },
    ],
    // Started in order, before any test. The API's command first rebuilds the e2e database.
    webServer: [
        {
            name: "api",
            command: `node --import tsx ../../tests/e2e/support/prepare-database.ts && node --import tsx src/server.ts`,
            cwd: API_DIRECTORY,
            url: `${API_URL}/health`,
            env: {
                ...backendEnv,
                PORT: String(API_PORT),
                CLIENT_URL: WEB_URL,
                FX_PROVIDER: "simulated",
            },
            reuseExistingServer: false,
            timeout: 120_000,
            stdout: "ignore",
        },
        {
            name: "worker",
            command: "node --import tsx src/main.ts",
            cwd: WORKER_DIRECTORY,
            env: { ...backendEnv, LOG_LEVEL: "info" },
            wait: { stdout: /"msg":"worker started"/u },
            reuseExistingServer: false,
            timeout: 60_000,
        },
        {
            name: "web",
            command: `bunx vite --port ${WEB_PORT} --strictPort`,
            cwd: WEB_DIRECTORY,
            url: WEB_URL,
            env: { API_PROXY_TARGET: API_URL, VITE_API_URL: "/api" },
            reuseExistingServer: false,
            timeout: 60_000,
        },
    ],
});
