import { trace } from "@opentelemetry/api";
import { NoopSpanProcessor } from "@opentelemetry/sdk-trace-node";
import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createLogger } from "./logger";
import { registerTracing } from "./tracing";

function captureLogs() {
    const lines: Record<string, unknown>[] = [];
    const destination = new Writable({
        write(chunk, _encoding, callback) {
            lines.push(JSON.parse(String(chunk)));
            callback();
        },
    });
    return { lines, destination };
}

describe("createLogger", () => {
    it("tags every line with its service", () => {
        const { lines, destination } = captureLogs();
        createLogger({ service: "orders-test", destination }).info("hello");

        expect(lines[0]).toMatchObject({ service: "orders-test", level: "info", msg: "hello" });
    });

    it("adds the active trace and span ids, and only inside a span", () => {
        const { lines, destination } = captureLogs();
        const logger = createLogger({ service: "orders-test", destination });
        registerTracing({ serviceName: "orders-test", spanProcessors: [new NoopSpanProcessor()] });

        const spanContext = trace.getTracer("test").startActiveSpan("work", (span) => {
            logger.info("inside");
            span.end();
            return span.spanContext();
        });
        logger.info("outside");

        expect(lines[0]).toMatchObject({
            trace_id: spanContext.traceId,
            span_id: spanContext.spanId,
        });
        expect(lines[1]).not.toHaveProperty("trace_id");
    });

    it("redacts customer data and credentials", () => {
        const { lines, destination } = captureLogs();
        createLogger({ service: "orders-test", destination }).info(
            {
                email: "jane@example.com",
                customer: { email: "jane@example.com", name: "Jane" },
                token: "secret",
                data: { email: "jane@example.com" },
                orderId: "ord_1",
            },
            "order event",
        );

        const serialized = JSON.stringify(lines[0]);
        expect(serialized).not.toContain("jane@example.com");
        expect(serialized).not.toContain("secret");
        expect(serialized).not.toContain("Jane");
        expect(lines[0]).toMatchObject({ orderId: "ord_1" });
    });
});
