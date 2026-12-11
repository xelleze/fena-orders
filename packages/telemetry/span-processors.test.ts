import { NoopSpanProcessor } from "@opentelemetry/sdk-trace-node";
import { describe, expect, it } from "vitest";
import { createSpanProcessors } from "./span-processors";

describe("span export configuration", () => {
    it.each([undefined, "none"] as const)("records without exporting when the exporter is %s", (exporter) => {
        const processors = createSpanProcessors({ exporter, axiomToken: "unused", axiomDataset: "orders-api" });
        expect(processors).toHaveLength(1);
        expect(processors[0]).toBeInstanceOf(NoopSpanProcessor);
    });

    it("exports to Axiom only when explicitly enabled with a token", async () => {
        const processors = createSpanProcessors({
            exporter: "axiom",
            axiomToken: "t",
            axiomDataset: "orders-api",
            axiomTracesUrl: "http://127.0.0.1:9/v1/traces",
        });
        expect(processors).toHaveLength(1);
        expect(processors[0]).not.toBeInstanceOf(NoopSpanProcessor);
        await processors[0]?.shutdown();
    });

    it("refuses Axiom export without a token", () => {
        expect(() =>
            createSpanProcessors({ exporter: "axiom", axiomToken: undefined, axiomDataset: "orders-api" }),
        ).toThrow("TRACE_EXPORTER=axiom requires AXIOM_TOKEN");
    });
});
