import type { JobHandler } from "../worker";
import { diagnosticPingHandler } from "./diagnostic-ping";

export const handlers: readonly JobHandler[] = [diagnosticPingHandler as JobHandler];
