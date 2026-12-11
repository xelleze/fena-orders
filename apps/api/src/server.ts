import cors from "@elysia/cors";
import { node } from "@elysia/node";
import { ErrorCode } from "@orders/errors";
import { Elysia } from "elysia";
import { checkoutRouter } from "./checkout/checkout.router";
import { customersRouter } from "./customers/customers.router";
import { healthRouter } from "./health/health.router";
import { ordersRouter } from "./orders/orders.router";
import { productsRouter } from "./products/products.router";
import { database } from "./utils/database";
import { env } from "./utils/env";
import { handleThrownError } from "./utils/errors";
import { logger } from "./utils/logger";
import { startQueueInBackground, stopQueue } from "./utils/queue";
import { flushTelemetry, setRequestAttributes, telemetryPlugin } from "./utils/otel";
import { onShutdownRequest } from "./utils/shutdown";

const APP_ORIGIN = new URL(env.CLIENT_URL).origin;
const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const PORT = env.PORT ?? 3000;
const SHUTDOWN_TIMEOUT_MS = 10_000;

const app = new Elysia({ adapter: node() })
    .use(telemetryPlugin)
    .use(
        cors({
            origin: env.CLIENT_URL,
            methods: ["GET", "POST", "PATCH", "DELETE", "PUT", "OPTIONS"],
            credentials: true,
            exposeHeaders: ["x-trace-id"],
        }),
    )
    .onError(handleThrownError)
    // CSRF: SameSite=Lax alone doesn't cover same-site subdomains. Browsers always send Origin on
    // these methods, so a missing one means a non-browser client, which CSRF can't come from.
    .onRequest(function rejectCrossOriginWrites({ request, set }) {
        if (!UNSAFE_METHODS.has(request.method)) return;

        const origin = request.headers.get("origin");
        if (origin === null || origin === APP_ORIGIN) return;

        setRequestAttributes({
            "app.outcome": "forbidden",
            "security.csrf_rejected": true,
            "security.request_origin": origin,
        });
        set.status = 403;
        return { code: ErrorCode.FORBIDDEN, message: "Cross-origin request blocked." };
    })
    .use(healthRouter)
    .use(productsRouter)
    .use(customersRouter)
    .use(checkoutRouter)
    .use(ordersRouter)
    .listen(PORT, () => {
        logger.info({ port: PORT, traceExporter: env.TRACE_EXPORTER ?? "none" }, "api started");
        startQueueInBackground();
    });

onShutdownRequest(async (reason) => {
    logger.info({ reason }, "api stopping");
    const deadline = setTimeout(() => {
        logger.error({ timeoutMs: SHUTDOWN_TIMEOUT_MS }, "api shutdown timed out");
        process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();

    try {
        await app.stop();
        await stopQueue();
        await database.close();
        logger.info("api stopped");
        await flushTelemetry();
    } catch (error) {
        logger.error({ err: error }, "api shutdown failed");
        process.exitCode = 1;
    } finally {
        clearTimeout(deadline);
        process.disconnect?.();
    }
});

export type App = typeof app;
