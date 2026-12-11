import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import {
    BatchSpanProcessor,
    NoopSpanProcessor,
    type ReadableSpan,
    type SpanProcessor,
} from "@opentelemetry/sdk-trace-node";

const MAX_ATTRIBUTE_STRING_LENGTH = 4_096;
const MAX_STACK_ATTRIBUTE_STRING_LENGTH = 12_000;

const REQUEST_HEADER_ALLOWLIST = new Set(["accept", "content-type", "origin"]);

const RESPONSE_HEADER_ALLOWLIST = new Set(["cache-control", "content-type"]);

const DROPPED_ATTRIBUTE_KEYS = new Set([
    "http.request.body",
    "http.request.body.size",
    "http.request.cookie",
    "http.response.body",
    "http.response.body.size",
    "url.query",
]);

type TraceSpan = Parameters<SpanProcessor["onStart"]>[0];
type TraceParentContext = Parameters<SpanProcessor["onStart"]>[1];

export function truncate(value: string, maxLength = MAX_ATTRIBUTE_STRING_LENGTH) {
    if (value.length <= maxLength) {
        return value;
    }

    return `${value.slice(0, maxLength)}…`;
}

function sanitizeUrlAttributes(attributes: Record<string, unknown>) {
    const urlFull = attributes["url.full"];
    if (typeof urlFull !== "string") {
        return;
    }

    try {
        const url = new URL(urlFull);
        attributes["url.full"] = `${url.origin}${url.pathname}`;
    } catch {
        const queryIndex = urlFull.indexOf("?");
        if (queryIndex >= 0) {
            attributes["url.full"] = urlFull.slice(0, queryIndex);
        }
    }
}

function sanitizeHeaderAttributes(attributes: Record<string, unknown>) {
    for (const key of Object.keys(attributes)) {
        if (DROPPED_ATTRIBUTE_KEYS.has(key)) {
            delete attributes[key];
            continue;
        }

        if (key.startsWith("http.request.header.")) {
            const headerName = key.slice("http.request.header.".length);
            if (!REQUEST_HEADER_ALLOWLIST.has(headerName)) {
                delete attributes[key];
            }
            continue;
        }

        if (key.startsWith("http.response.header.")) {
            const headerName = key.slice("http.response.header.".length);
            if (!RESPONSE_HEADER_ALLOWLIST.has(headerName)) {
                delete attributes[key];
            }
        }
    }
}

function sanitizeErrorAttributes(attributes: Record<string, unknown>) {
    const errorMessage = attributes["error.message"];
    if (typeof errorMessage === "string") {
        attributes["error.message"] = truncate(errorMessage);
    }

    const errorStack = attributes["error.stack"];
    if (typeof errorStack === "string") {
        attributes["error.stack"] = truncate(errorStack, MAX_STACK_ATTRIBUTE_STRING_LENGTH);
    }
}

function sanitizeSpan(span: ReadableSpan) {
    const attributes = span.attributes as Record<string, unknown>;

    sanitizeUrlAttributes(attributes);
    sanitizeHeaderAttributes(attributes);
    sanitizeErrorAttributes(attributes);
}

class SanitizingSpanProcessor implements SpanProcessor {
    constructor(private readonly delegate: SpanProcessor) {}

    forceFlush() {
        return this.delegate.forceFlush();
    }

    onEnd(span: ReadableSpan) {
        sanitizeSpan(span);
        this.delegate.onEnd(span);
    }

    onStart(span: TraceSpan, parentContext: TraceParentContext) {
        this.delegate.onStart(span, parentContext);
    }

    shutdown() {
        return this.delegate.shutdown();
    }
}

export type TraceExporter = "none" | "axiom";

export type SpanExportOptions = {
    exporter: TraceExporter | undefined;
    axiomToken: string | undefined;
    axiomDataset: string;
    axiomTracesUrl?: string | undefined;
};

const DEFAULT_AXIOM_TRACES_URL = "https://api.axiom.co/v1/traces";

function axiomSpanProcessor(token: string, dataset: string, url: string) {
    return new SanitizingSpanProcessor(
        new BatchSpanProcessor(
            new OTLPTraceExporter({
                url,
                headers: {
                    Authorization: `Bearer ${token}`,
                    "X-Axiom-Dataset": dataset,
                },
            }),
        ),
    );
}

// Export is opt-in and independent of NODE_ENV. Without it spans are still recorded for trace IDs and
// propagation. The no-op processor is required: with no processors the SDK never registers its
// tracer provider (so no spans or trace IDs), and with spanProcessors unset it falls back to an OTLP
// exporter on localhost.
export function createSpanProcessors(options: SpanExportOptions): SpanProcessor[] {
    if ((options.exporter ?? "none") === "none") return [new NoopSpanProcessor()];
    if (!options.axiomToken) throw new Error("TRACE_EXPORTER=axiom requires AXIOM_TOKEN");
    return [
        axiomSpanProcessor(
            options.axiomToken,
            options.axiomDataset,
            options.axiomTracesUrl ?? DEFAULT_AXIOM_TRACES_URL,
        ),
    ];
}
