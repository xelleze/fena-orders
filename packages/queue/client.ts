import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { PgBoss } from "pg-boss";

export type QueueRole = "producer" | "worker" | "migrator";

export type QueueClientOptions = {
    connectionString: string;
    applicationName: string;
    maxConnections: number;
    role: QueueRole;
};

const ROLE_SETTINGS = {
    producer: { migrate: false, supervise: false, schedule: false },
    worker: { migrate: false, supervise: true, schedule: true },
    migrator: { migrate: true, supervise: false, schedule: false },
} as const;

export function createQueueClient(options: QueueClientOptions) {
    return new PgBoss({
        connectionString: options.connectionString,
        application_name: options.applicationName,
        max: options.maxConnections,
        ...ROLE_SETTINGS[options.role],
        // W3C Trace Context only: the global propagator would also store Baggage on every job row.
        openTelemetry: { propagateContext: true, propagator: new W3CTraceContextPropagator() },
    });
}

export type QueueClient = PgBoss;
