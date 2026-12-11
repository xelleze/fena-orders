import { describe, expect, it } from "vitest";
import { isWithinRefundWindow } from "./payment";

describe("isWithinRefundWindow", () => {
    const paidAt = new Date("2026-01-01T12:00:00.000Z");

    it.each([
        ["just after payment", "2026-01-01T12:00:00.001Z", true],
        ["exactly 30 elapsed days later", "2026-01-31T12:00:00.000Z", true],
        ["one millisecond after 30 days", "2026-01-31T12:00:00.001Z", false],
    ])("%s", (_, now, expected) => {
        expect(isWithinRefundWindow(paidAt, new Date(now))).toBe(expected);
    });
});
