import { createLogger } from "@orders/telemetry";
import { env } from "./env";

export const logger = createLogger({ service: "orders-api", level: env.LOG_LEVEL ?? "info" });
