import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor, isValidPageSize } from "./pagination";

describe("pagination cursors", () => {
    it.each(["syn-prd-001", "SKU 42:béta/₂", "literal%2Fpercent", "😀"])("round-trips %j", (id) => {
        const cursor = encodeCursor(id);

        expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/u);
        expect(decodeCursor(cursor)).toEqual({ ok: true, value: id });
    });

    it.each([
        ["empty", ""],
        ["not base64url", "a+b/"],
        ["padded", "YQ=="],
        ["non-canonical trailing bits", "YR"],
        ["invalid UTF-8", "_w"],
        ["blank id", "IA"],
        ["too long", "A".repeat(1_025)],
    ])("rejects a cursor that is %s", (_label, cursor) => {
        const decoded = decodeCursor(cursor);

        expect(decoded.ok).toBe(false);
        expect(!decoded.ok && decoded.error.toApiError()).toEqual({
            code: "VALIDATION",
            message: "The pagination cursor is invalid.",
        });
    });
});

describe("page sizes", () => {
    it.each([1, 20, 100])("accepts %d", (size) => expect(isValidPageSize(size)).toBe(true));
    it.each([0, -1, 101, 1.5, Number.NaN])("rejects %d", (size) => expect(isValidPageSize(size)).toBe(false));
});
