import { fileURLToPath } from "node:url";

export const E2E_DATABASE_URL =
    process.env.E2E_DATABASE_URL ?? "postgres://dev:dev@localhost:5432/orders_e2e_test";

export const API_PORT = 3200;
export const WEB_PORT = 3201;
export const API_URL = `http://localhost:${API_PORT}`;
export const WEB_URL = `http://localhost:${WEB_PORT}`;

export const API_DIRECTORY = fileURLToPath(new URL("../../../apps/api", import.meta.url));
export const WORKER_DIRECTORY = fileURLToPath(new URL("../../../apps/worker", import.meta.url));
export const WEB_DIRECTORY = fileURLToPath(new URL("../../../apps/web", import.meta.url));
