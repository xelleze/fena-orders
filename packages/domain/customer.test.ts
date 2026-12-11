import { describe, expect, it } from "vitest";
import { isValidEmail, MAX_EMAIL_LENGTH, normalizeEmail } from "./customer";

describe("customer email rules", () => {
    it("normalizes by trimming and lower-casing only", () => {
        expect(normalizeEmail("  Ava.Thompson+Shop@Example.COM ")).toBe("ava.thompson+shop@example.com");
    });

    it("accepts addresses up to the 254-character limit", () => {
        const longest = `${"a".repeat(MAX_EMAIL_LENGTH - "@example.com".length)}@example.com`;

        expect(longest).toHaveLength(254);
        expect(isValidEmail(longest)).toBe(true);
        expect(isValidEmail(`a${longest}`)).toBe(false);
    });

    it.each(["", "plain", "@example.com", "a@", "a@example", "a b@example.com", "a@b@c.com", " a@example.com"])(
        "rejects %j",
        (email) => expect(isValidEmail(email)).toBe(false),
    );
});
