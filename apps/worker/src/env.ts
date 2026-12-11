import { type } from "arktype";

const PoolSize = type("string.integer.parse").to("1 <= number <= 100");
const BatchSize = type("string.integer.parse").to("1 <= number <= 10000");

const WorkerEnvSchema = type({
    DATABASE_URL: "string > 0",
    "DATABASE_POOL_MAX?": PoolSize,
    "QUEUE_POOL_MAX?": PoolSize,
    "EXPIRATION_SWEEP_BATCH_SIZE?": BatchSize,
    "LOG_LEVEL?": "'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent'",
    TZ: "'UTC'",
    "NODE_ENV?": "'development' | 'production' | 'test'",
    "TRACE_EXPORTER?": "'none' | 'axiom'",
    "AXIOM_TOKEN?": "string > 0",
    "AXIOM_TRACES_URL?": "string.url",
}).narrow(
    (env, ctx) =>
        env.TRACE_EXPORTER !== "axiom" ||
        env.AXIOM_TOKEN !== undefined ||
        ctx.reject({ path: ["AXIOM_TOKEN"], expected: "set when TRACE_EXPORTER is axiom" }),
);

export function parseWorkerEnv(source: Record<string, string | undefined>) {
    const parsed = WorkerEnvSchema(source);
    if (parsed instanceof type.errors) return { ok: false as const, summary: parsed.summary };
    return { ok: true as const, env: parsed };
}
