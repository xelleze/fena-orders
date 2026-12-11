import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, escapeIdentifier } from "pg";
import { assertTestDatabase } from "../../support/test-database";
import { customersFor, PROJECTS } from "./customers";
import { E2E_DATABASE_URL, WORKER_DIRECTORY } from "./environment";

const SYNTHETIC_PRODUCTS = fileURLToPath(
    new URL("../../../packages/db/seed/seed-data/synthetic/products.json", import.meta.url),
);

async function recreateDatabase() {
    assertTestDatabase(E2E_DATABASE_URL);
    const name = decodeURIComponent(new URL(E2E_DATABASE_URL).pathname.slice(1));
    const maintenance = new URL(E2E_DATABASE_URL);
    maintenance.pathname = "/postgres";
    const client = new Client({ connectionString: maintenance.toString() });
    await client.connect();
    try {
        await client.query(`DROP DATABASE IF EXISTS ${escapeIdentifier(name)} WITH (FORCE)`);
        await client.query(`CREATE DATABASE ${escapeIdentifier(name)}`);
    } finally {
        await client.end();
    }
}

function runWorkerScript(script: string, env: Record<string, string>) {
    const result = spawnSync(process.execPath, ["--import", "tsx", script], {
        cwd: WORKER_DIRECTORY,
        env: {
            ...process.env,
            DATABASE_URL: E2E_DATABASE_URL,
            TZ: "UTC",
            LOG_LEVEL: "warn",
            ...env,
        },
        stdio: "inherit",
    });
    if (result.status !== 0) throw new Error(`${script} exited with ${result.status}`);
}

function writeSeedDirectory() {
    const directory = mkdtempSync(join(tmpdir(), "orders-e2e-seed-"));
    copyFileSync(SYNTHETIC_PRODUCTS, join(directory, "products.json"));
    const customers = PROJECTS.flatMap((project) => Object.values(customersFor(project)));
    writeFileSync(join(directory, "customers.json"), JSON.stringify(customers, null, 2));
    return directory;
}

await recreateDatabase();
runWorkerScript("src/migrate.ts", {});
runWorkerScript("src/seed.ts", { SEED_DATA_DIR: writeSeedDirectory() });
