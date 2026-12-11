import { type } from "arktype";
import { describe, expect, it } from "vitest";
import { readJobData, toJobData } from "./job-data";
import { defineQueue } from "./queues";

const queue = defineQueue({
    name: "test.job-data",
    version: 2,
    payload: type({ email: "string.email", quantity: "number.integer > 0" }),
    options: {},
});

describe("job data", () => {
    it("wraps a payload in the queue's current version and reads it back", () => {
        const payload = { email: "buyer@example.com", quantity: 1 };

        const data = toJobData(queue, payload);

        expect(data).toEqual({ version: 2, payload });
        expect(readJobData(queue, data)).toEqual({ ok: true, value: payload });
    });

    it("rejects data that is not a versioned envelope", () => {
        const result = readJobData(queue, { email: "buyer@example.com", quantity: 1 });

        expect(result).toMatchObject({ ok: false, error: { reason: "invalid_payload" } });
    });

    it("rejects a version other than the queue's current one", () => {
        const result = readJobData(queue, { version: 1, payload: { email: "buyer@example.com", quantity: 1 } });

        expect(result).toEqual({
            ok: false,
            error: { reason: "unsupported_version", version: 1, supportedVersion: 2 },
        });
    });

    it("reports schema issues by path and code without the offending values", () => {
        const result = readJobData(queue, { version: 2, payload: { email: "not-an-email", quantity: 0 } });

        expect(result).toEqual({
            ok: false,
            error: {
                reason: "invalid_payload",
                issues: [
                    { path: "email", code: "pattern" },
                    { path: "quantity", code: "min" },
                ],
            },
        });
        expect(JSON.stringify(result)).not.toContain("not-an-email");
    });
});
