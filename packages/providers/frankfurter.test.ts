import { describe, expect, it } from "vitest";
import { createFrankfurterProvider, interpretFrankfurterBody } from "./frankfurter";

const NOW = new Date("2026-12-11T12:00:00Z");
const clock = () => NOW;

function respond(body: string, status = 200): typeof fetch {
    return () => Promise.resolve(new Response(body, { status, headers: { "content-type": "application/json" } }));
}

describe("Frankfurter response parsing", () => {
    it("reads the live v2 shape", () => {
        expect(interpretFrankfurterBody('{"date":"2026-12-11","base":"GBP","quote":"EUR","rate":1.199}', NOW)).toEqual({
            ok: true,
            value: { rate: { units: 1_199n, scale: 3 }, observedAt: new Date("2026-12-11T00:00:00Z") },
        });
    });

    it("keeps every digit of the rate the JSON carried", () => {
        const body = '{"date":"2026-12-10","base":"GBP","quote":"EUR","rate":1.10000000000000000001}';
        const result = interpretFrankfurterBody(body, NOW);
        expect(result.ok && result.value.rate).toEqual({ units: 110_000_000_000_000_000_001n, scale: 20 });
    });

    it("takes the top-level rate, not a nested one", () => {
        const body = '{"meta":{"rate":9},"date":"2026-12-10","base":"GBP","quote":"EUR","rate":1.2}';
        const result = interpretFrankfurterBody(body, NOW);
        expect(result.ok && result.value.rate).toEqual({ units: 12n, scale: 1 });
    });

    it.each([
        ["malformed JSON", "{"],
        ["a non-object", "[1]"],
        ["a missing rate", '{"date":"2026-12-11","base":"GBP","quote":"EUR"}'],
        ["a string rate", '{"date":"2026-12-11","base":"GBP","quote":"EUR","rate":"1.2"}'],
        ["a zero rate", '{"date":"2026-12-11","base":"GBP","quote":"EUR","rate":0}'],
        ["a negative rate", '{"date":"2026-12-11","base":"GBP","quote":"EUR","rate":-1.2}'],
        ["the wrong base", '{"date":"2026-12-11","base":"USD","quote":"EUR","rate":1.2}'],
        ["the wrong quote", '{"date":"2026-12-11","base":"GBP","quote":"USD","rate":1.2}'],
        ["an impossible date", '{"date":"2026-02-30","base":"GBP","quote":"EUR","rate":1.2}'],
        ["a timestamp date", '{"date":"2026-12-11T00:00:00Z","base":"GBP","quote":"EUR","rate":1.2}'],
        ["a future date", '{"date":"2026-12-12","base":"GBP","quote":"EUR","rate":1.2}'],
        [
            "an oversized body",
            `{"date":"2026-12-11","base":"GBP","quote":"EUR","rate":1.2,"pad":"${"x".repeat(5_000)}"}`,
        ],
    ])("rejects %s as a permanent invalid response", (_, body) => {
        expect(interpretFrankfurterBody(body, NOW)).toEqual({
            ok: false,
            error: { reason: "invalid_response", retryable: false },
        });
    });
});

describe("Frankfurter provider", () => {
    it("requests the GBP/EUR v2 endpoint without credentials", async () => {
        const requests: { url: string; init: RequestInit | undefined }[] = [];
        const provider = createFrankfurterProvider({
            clock,
            fetch: (url, init) => {
                requests.push({ url: String(url), init });
                return respond('{"date":"2026-12-11","base":"GBP","quote":"EUR","rate":1.199}')(url, init);
            },
        });

        expect((await provider.fetchGbpEur()).ok).toBe(true);
        expect(requests.map((request) => request.url)).toEqual(["https://api.frankfurter.dev/v2/rate/GBP/EUR"]);
        expect(requests[0]?.init?.signal).toBeInstanceOf(AbortSignal);
        expect(JSON.stringify(requests[0]?.init?.headers)).not.toMatch(/authorization|key/iu);
    });

    it("uses a configured base URL", async () => {
        const urls: string[] = [];
        const provider = createFrankfurterProvider({
            clock,
            baseUrl: "http://127.0.0.1:9/",
            fetch: (url) => {
                urls.push(String(url));
                return Promise.reject(new TypeError("fetch failed"));
            },
        });
        await provider.fetchGbpEur();
        expect(urls).toEqual(["http://127.0.0.1:9/v2/rate/GBP/EUR"]);
    });

    it.each([
        [500, true],
        [503, true],
        [429, true],
        [404, false],
        [400, false],
    ])("classifies HTTP %d (retryable: %s)", async (status, retryable) => {
        const provider = createFrankfurterProvider({ clock, fetch: respond("{}", status) });
        expect(await provider.fetchGbpEur()).toEqual({ ok: false, error: { reason: "http_status", retryable } });
    });

    it("classifies a network failure as temporary", async () => {
        const provider = createFrankfurterProvider({
            clock,
            fetch: () => Promise.reject(new TypeError("fetch failed")),
        });
        expect(await provider.fetchGbpEur()).toEqual({ ok: false, error: { reason: "network", retryable: true } });
    });

    it("gives up after the timeout and classifies it as temporary", async () => {
        const provider = createFrankfurterProvider({
            clock,
            timeoutMs: 20,
            fetch: (_url, init) =>
                new Promise((_resolve, reject) => {
                    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
                }),
        });
        expect(await provider.fetchGbpEur()).toEqual({ ok: false, error: { reason: "timeout", retryable: true } });
    });

    it("classifies a malformed success body as permanent", async () => {
        const provider = createFrankfurterProvider({ clock, fetch: respond("<html>") });
        expect(await provider.fetchGbpEur()).toEqual({
            ok: false,
            error: { reason: "invalid_response", retryable: false },
        });
    });
});
