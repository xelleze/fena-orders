import { getCurrentSpan, opentelemetry } from "@elysia/opentelemetry";
import { createSpanProcessors, truncate } from "@orders/telemetry";
import { AsyncLocalStorage } from "node:async_hooks";
import { Elysia } from "elysia";
import { trace } from "elysia/trace";
import { env } from "./env";

const SERVICE_NAME = "orders-api";

type AttributeValue = string | number | boolean | string[];
type RootSpan = NonNullable<ReturnType<typeof getCurrentSpan>>;

/**
 * The OpenTelemetry plugin makes each lifecycle phase the active span, so request attributes are set
 * on the root span captured when the request starts.
 */
const rootSpanStore = new AsyncLocalStorage<RootSpan>();

function normalizeAttributeValue(value: unknown): AttributeValue | undefined {
    if (value == null) return undefined;
    if (typeof value === "string") return truncate(value);
    if (typeof value === "number" || typeof value === "boolean") return value;
    if (Array.isArray(value)) return value.map((item) => truncate(String(item)));
    return truncate(String(value));
}

export function setRequestAttributes(attributes: Record<string, unknown>) {
    const normalized: Record<string, AttributeValue> = {};
    for (const [key, value] of Object.entries(attributes)) {
        const attribute = normalizeAttributeValue(value);
        if (attribute !== undefined) normalized[key] = attribute;
    }
    (rootSpanStore.getStore() ?? getCurrentSpan())?.setAttributes(normalized);
}

export function setRequestError(error: unknown, attributes?: Record<string, unknown>) {
    const errorAttributes: Record<string, unknown> = { "app.error": true };

    if (error instanceof Error) {
        errorAttributes["error.type"] = error.name || error.constructor.name;
        errorAttributes["error.message"] = error.message;
    } else {
        errorAttributes["error.message"] = String(error);
    }

    if (typeof error === "object" && error !== null) {
        if ("code" in error && error.code != null) {
            errorAttributes["app.error.code"] = String(error.code);
        }

        if ("constraint" in error && error.constraint != null) {
            errorAttributes["app.error.constraint"] = String(error.constraint);
        }

        if ("status" in error && typeof error.status === "number") {
            errorAttributes["app.error.status"] = error.status;
        }
    }

    setRequestAttributes({ ...errorAttributes, ...attributes });
}

const spanProcessors = createSpanProcessors({
    exporter: env.TRACE_EXPORTER,
    axiomToken: env.AXIOM_TOKEN,
    axiomDataset: SERVICE_NAME,
    axiomTracesUrl: env.AXIOM_TRACES_URL,
});

export async function flushTelemetry() {
    await Promise.all(spanProcessors.map((processor) => processor.shutdown()));
}

export const telemetryPlugin = new Elysia({ name: "telemetry" })
    .use(trace())
    .use(
        opentelemetry({
            serviceName: SERVICE_NAME,
            instrumentations: [],
            spanProcessors,
        }),
    )
    .trace("global", ({ context }) => {
        const rootSpan = getCurrentSpan();
        if (rootSpan) {
            rootSpanStore.enterWith(rootSpan);
            context.set.headers["x-trace-id"] = rootSpan.spanContext().traceId;
        }
    });
