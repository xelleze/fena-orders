import { getCurrentSpan, opentelemetry } from "@elysia/opentelemetry";
import { createSpanProcessors, truncate } from "@orders/telemetry";
import { AsyncLocalStorage } from "node:async_hooks";
import { Elysia } from "elysia";
import { trace } from "elysia/trace";
import { env } from "./env";

const SERVICE_NAME = "orders-api";

type NormalizedTraceAttributeValue = string | number | boolean | string[] | number[] | boolean[];
type NormalizedTraceAttributes = Record<string, NormalizedTraceAttributeValue>;

type RootSpan = NonNullable<ReturnType<typeof getCurrentSpan>>;

/**
 * Stores a reference to the root request span for the current async context.
 *
 * The `@elysia/opentelemetry` plugin creates child spans for each lifecycle
 * phase (Transform, BeforeHandle, Handle, etc.) and mutates the active span
 * via `setParent()`. This means `getCurrentSpan()` inside a handler returns
 * the Handle child span, not the root.
 *
 * We capture the root span at the top of the `.trace()` callback (where it's
 * still the active span) and store it here so `setRequestAttributes()` can
 * always target the root span — where request-level attributes like
 * `enduser.id` belong.
 *
 * AsyncLocalStorage scopes automatically to the request's async context
 * (established by the plugin's `.wrap()`) and requires no manual cleanup.
 */
const rootSpanStore = new AsyncLocalStorage<RootSpan>();

function safeStringify(value: unknown) {
    try {
        return JSON.stringify(value);
    } catch {
        return String(value);
    }
}

function hasAttributes(attributes: NormalizedTraceAttributes) {
    return Object.keys(attributes).length > 0;
}

function normalizeAttributeValue(value: unknown) {
    if (value == null) {
        return;
    }

    if (typeof value === "string") {
        return truncate(value);
    }

    if (typeof value === "number" || typeof value === "boolean") {
        return value;
    }

    if (typeof value === "bigint") {
        return value.toString();
    }

    if (value instanceof Date) {
        return value.toISOString();
    }

    if (value instanceof URL) {
        return value.toString();
    }

    if (value instanceof Error) {
        return truncate(`${value.name}: ${value.message}`);
    }

    if (Array.isArray(value)) {
        if (value.length === 0) {
            return;
        }

        if (value.every((item) => typeof item === "string")) {
            return value.map((item) => truncate(item));
        }

        if (value.every((item) => typeof item === "number")) {
            return value;
        }

        if (value.every((item) => typeof item === "boolean")) {
            return value;
        }

        return truncate(safeStringify(value));
    }

    if (typeof value === "object") {
        return truncate(safeStringify(value));
    }

    return truncate(String(value));
}

function normalizeAttributes(attributes: Record<string, unknown>): NormalizedTraceAttributes {
    const normalized: NormalizedTraceAttributes = {};

    for (const [key, value] of Object.entries(attributes)) {
        const normalizedValue = normalizeAttributeValue(value);
        if (normalizedValue !== undefined) {
            normalized[key] = normalizedValue;
        }
    }

    return normalized;
}

/**
 * Set attributes on the root request span.
 *
 * Reads the root span from `AsyncLocalStorage` so attributes like
 * `enduser.id` and `auth.session.id` always land on the top-level
 * trace span — not buried in child spans.
 */
export function setRequestAttributes(attributes: Record<string, unknown>) {
    const normalizedAttributes = normalizeAttributes(attributes);
    if (!hasAttributes(normalizedAttributes)) {
        return false;
    }

    const rootSpan = rootSpanStore.getStore();
    if (rootSpan) {
        rootSpan.setAttributes(normalizedAttributes);
        return true;
    }

    // Fallback: if no root span stored, try the current active span
    const activeSpan = getCurrentSpan();
    if (!activeSpan) {
        return false;
    }

    activeSpan.setAttributes(normalizedAttributes);
    return true;
}

export function setRequestError(error: unknown, attributes?: Record<string, unknown>) {
    const errorAttributes: Record<string, unknown> = {
        "app.error": true,
    };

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

    return setRequestAttributes({ ...errorAttributes, ...attributes });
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
        // At the top of the .trace() callback, getCurrentSpan() still
        // returns the root span (before the plugin's phase hooks create
        // child spans and mutate the active context via setParent()).
        const rootSpan = getCurrentSpan();
        if (rootSpan) {
            rootSpanStore.enterWith(rootSpan);
            context.set.headers["x-trace-id"] = rootSpan.spanContext().traceId;
        }
    });
