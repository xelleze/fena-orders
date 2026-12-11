import { setTimeout as sleep } from "node:timers/promises";

type WaitOptions = {
    timeoutMs?: number;
    intervalMs?: number;
    description?: string | (() => string);
};

export function waitFor<T>(
    probe: () => T | undefined | null | false | Promise<T | undefined | null | false>,
    { timeoutMs = 15_000, intervalMs = 100, description = "condition" }: WaitOptions = {},
): Promise<T> {
    const deadline = Date.now() + timeoutMs;

    async function attempt(): Promise<T> {
        const value = await probe();
        if (value) return value;
        if (Date.now() >= deadline) {
            const what = typeof description === "function" ? description() : description;
            throw new Error(`Timed out after ${timeoutMs}ms waiting for ${what}`);
        }
        await sleep(intervalMs);
        return attempt();
    }

    return attempt();
}

export async function rejectAfter(ms: number, message: string): Promise<never> {
    await sleep(ms);
    throw new Error(message);
}
