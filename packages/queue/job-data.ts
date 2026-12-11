import { Result, type ResultValue } from "@orders/errors";
import { type } from "arktype";
import type { PayloadOf, QueueDefinition } from "./queues";

const JobEnvelope = type({ version: "number.integer > 0", payload: "object" });

export type JobData<Payload extends object = object> = { version: number; payload: Payload };

export type JobIssue = { path: string; code: string };

/** Paths and codes only: arktype's messages can quote payload values, which may be personal data. */
export type JobRejection =
    | { reason: "invalid_payload"; issues: JobIssue[] }
    | { reason: "unsupported_version"; version: number; supportedVersion: number };

function issuesOf(errors: type.errors): JobIssue[] {
    return errors.issues.map((issue) => ({ path: issue.propString || "(root)", code: issue.code }));
}

export function toJobData<Q extends QueueDefinition>(queue: Q, payload: PayloadOf<Q>): JobData {
    return { version: queue.version, payload };
}

export function readJobData<Q extends QueueDefinition>(
    queue: Q,
    data: unknown,
): ResultValue<PayloadOf<Q>, JobRejection> {
    const envelope = JobEnvelope(data);
    if (envelope instanceof type.errors) {
        return Result.err({ reason: "invalid_payload", issues: issuesOf(envelope) });
    }

    if (envelope.version !== queue.version) {
        return Result.err({
            reason: "unsupported_version",
            version: envelope.version,
            supportedVersion: queue.version,
        });
    }

    const payload = queue.payload(envelope.payload);
    if (payload instanceof type.errors) {
        return Result.err({ reason: "invalid_payload", issues: issuesOf(payload) });
    }

    return Result.ok(payload as PayloadOf<Q>);
}
