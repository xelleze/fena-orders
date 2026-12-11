export type ProviderFailure = {
    status: "temporary_failure" | "permanent_failure";
    code: string;
};

/**
 * Bounds a provider call. A timeout or an unexpected error is a temporary failure: the provider
 * may or may not have acted, so the retry relies on the provider's idempotency key.
 */
export async function callWithTimeout<T extends { status: string }>(
    call: (signal: AbortSignal) => Promise<T>,
    timeoutMs: number,
): Promise<T | ProviderFailure> {
    const signal = AbortSignal.timeout(timeoutMs);
    const timedOut = new Promise<ProviderFailure>((resolve) => {
        signal.addEventListener(
            "abort",
            () => resolve({ status: "temporary_failure", code: "timeout" }),
            { once: true },
        );
    });
    try {
        return await Promise.race([call(signal), timedOut]);
    } catch {
        return signal.aborted
            ? { status: "temporary_failure", code: "timeout" }
            : { status: "temporary_failure", code: "provider_error" };
    }
}
