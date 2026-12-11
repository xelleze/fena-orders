import { describe, expect, it } from "vitest";
import { createSimulatedProvider, SIMULATED_PROVIDER_ID } from "./simulated";

describe("simulated exchange rate provider", () => {
    it("returns 1.15 observed at the start of the current UTC day", async () => {
        const provider = createSimulatedProvider({ clock: () => new Date("2026-12-11T18:45:00Z") });

        expect(provider.id).toBe(SIMULATED_PROVIDER_ID);
        expect(await provider.fetchGbpEur()).toEqual({
            ok: true,
            value: { rate: { units: 115n, scale: 2 }, observedAt: new Date("2026-12-11T00:00:00Z") },
        });
    });

    it("never ages out, because each fetch is observed today", async () => {
        let now = new Date("2026-12-11T00:00:00Z");
        const provider = createSimulatedProvider({ clock: () => now });
        now = new Date("2027-01-30T09:00:00Z");
        const result = await provider.fetchGbpEur();
        expect(result.ok && result.value.observedAt).toEqual(new Date("2027-01-30T00:00:00Z"));
    });

    it("accepts a configured rate", async () => {
        const provider = createSimulatedProvider({ rate: "1.2", clock: () => new Date() });
        const result = await provider.fetchGbpEur();
        expect(result.ok && result.value.rate).toEqual({ units: 12n, scale: 1 });
    });

    it.each(["0", "-1.15", "abc", ""])("refuses the rate %j", (rate) => {
        expect(() => createSimulatedProvider({ rate, clock: () => new Date() })).toThrow(RangeError);
    });
});
