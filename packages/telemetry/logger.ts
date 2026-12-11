import { isSpanContextValid, trace } from "@opentelemetry/api";
import { pino, type DestinationStream, type Level } from "pino";

export type LogLevel = Level | "silent";

const REDACTED_PATHS = [
    "email",
    "*.email",
    "name",
    "*.name",
    "password",
    "*.password",
    "token",
    "*.token",
    "authorization",
    "*.authorization",
    "cookie",
    "*.cookie",
    "connectionString",
    "*.connectionString",
    "databaseUrl",
    "*.databaseUrl",
    "headers.authorization",
    "headers.cookie",
    "data",
    "*.data",
];

export type LoggerOptions = {
    service: string;
    level?: LogLevel;
    destination?: DestinationStream;
};

export function createLogger(options: LoggerOptions) {
    return pino(
        {
            level: options.level ?? "info",
            base: { service: options.service },
            timestamp: pino.stdTimeFunctions.isoTime,
            formatters: {
                level: (label) => ({ level: label }),
            },
            redact: { paths: REDACTED_PATHS, censor: "[REDACTED]" },
            mixin() {
                const spanContext = trace.getActiveSpan()?.spanContext();
                if (!spanContext || !isSpanContextValid(spanContext)) return {};
                return { trace_id: spanContext.traceId, span_id: spanContext.spanId };
            },
        },
        options.destination,
    );
}

export type Logger = ReturnType<typeof createLogger>;
