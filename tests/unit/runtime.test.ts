import { describe, expect, it } from "vitest";

describe("test runtime", () => {
    it("runs on Node.js, not Bun", () => {
        expect(process.release.name).toBe("node");
        expect(process.versions.bun).toBeUndefined();
    });
});
