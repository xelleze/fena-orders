import { type } from "arktype";

const PoolSize = type("string.integer.parse").to("1 <= number <= 100");
const Port = type("string.integer.parse").to("1 <= number <= 65535");
const PositiveDecimal = type(/^(?=.*[1-9])\d{1,6}(?:\.\d{1,12})?$/u);

const EnvSchema = type({
    DATABASE_URL: "string > 0",
    "DATABASE_POOL_MAX?": PoolSize,
    CLIENT_URL: "string > 0",
    "PORT?": Port,
    "LOG_LEVEL?": "'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent'",
    TZ: "'UTC'",
    "NODE_ENV?": "'development' | 'production' | 'test'",
    "TRACE_EXPORTER?": "'none' | 'axiom'",
    "AXIOM_TOKEN?": "string > 0",
    "AXIOM_TRACES_URL?": "string.url",
    "FX_PROVIDER?": "'simulated' | 'frankfurter'",
    "FX_SIMULATED_RATE?": PositiveDecimal,
    "FRANKFURTER_BASE_URL?": "string.url",
    "FX_FAILURE_COOLDOWN_SECONDS?": type("string.integer.parse").to("0 <= number <= 3600"),
}).narrow(
    (env, ctx) =>
        env.TRACE_EXPORTER !== "axiom" ||
        env.AXIOM_TOKEN !== undefined ||
        ctx.reject({ path: ["AXIOM_TOKEN"], expected: "set when TRACE_EXPORTER is axiom" }),
);

const parsed = EnvSchema(process.env);

if (parsed instanceof type.errors) {
    console.error("Invalid environment variables:\n");
    console.error(parsed.summary);
    process.exit(1);
}

export const env = parsed;
