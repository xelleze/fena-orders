import { describe, expect, it } from "vitest";
import { parseWorkerEnv } from "./env";

const base = { DATABASE_URL: "postgres://dev:dev@localhost:5432/orders_db", TZ: "UTC" };

describe("parseWorkerEnv", () => {
    it("accepts a minimal local configuration without observability credentials", () => {
        const result = parseWorkerEnv(base);
        expect(result.ok).toBe(true);
    });

    it("parses pool limits into numbers", () => {
        const result = parseWorkerEnv({ ...base, DATABASE_POOL_MAX: "3", QUEUE_POOL_MAX: "2" });
        expect(result).toMatchObject({ ok: true, env: { DATABASE_POOL_MAX: 3, QUEUE_POOL_MAX: 2 } });
    });

    it.each(["0", "abc", "1.5", "101"])("rejects pool limit %s", (value) => {
        expect(parseWorkerEnv({ ...base, DATABASE_POOL_MAX: value }).ok).toBe(false);
    });

    it("parses the expiration sweep batch size and rejects values outside 1–10000", () => {
        expect(parseWorkerEnv({ ...base, EXPIRATION_SWEEP_BATCH_SIZE: "250" })).toMatchObject({
            ok: true,
            env: { EXPIRATION_SWEEP_BATCH_SIZE: 250 },
        });
        expect(parseWorkerEnv({ ...base, EXPIRATION_SWEEP_BATCH_SIZE: "0" }).ok).toBe(false);
        expect(parseWorkerEnv({ ...base, EXPIRATION_SWEEP_BATCH_SIZE: "10001" }).ok).toBe(false);
    });

    it("requires a database URL", () => {
        expect(parseWorkerEnv({ TZ: "UTC" }).ok).toBe(false);
    });

    it("runs in production without telemetry credentials while export is off", () => {
        expect(parseWorkerEnv({ ...base, NODE_ENV: "production" }).ok).toBe(true);
        expect(parseWorkerEnv({ ...base, NODE_ENV: "production", TRACE_EXPORTER: "none" }).ok).toBe(true);
    });

    it("requires an Axiom token only when Axiom export is enabled", () => {
        const missing = parseWorkerEnv({ ...base, TRACE_EXPORTER: "axiom" });
        expect(missing.ok).toBe(false);
        expect(!missing.ok && missing.summary).toContain("AXIOM_TOKEN");
        expect(parseWorkerEnv({ ...base, TRACE_EXPORTER: "axiom", AXIOM_TOKEN: "t" }).ok).toBe(true);
    });

    it.each(["otlp", "Axiom", ""])("rejects the unknown exporter %j", (exporter) => {
        expect(parseWorkerEnv({ ...base, TRACE_EXPORTER: exporter }).ok).toBe(false);
    });

    it("never repeats a token in its error summary", () => {
        const result = parseWorkerEnv({
            ...base,
            TRACE_EXPORTER: "axiom",
            AXIOM_TOKEN: "s3cret",
            AXIOM_TRACES_URL: "nope",
        });
        expect(!result.ok && result.summary).not.toContain("s3cret");
    });
});
