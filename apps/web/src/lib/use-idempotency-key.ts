import { useRef } from "react";

/**
 * One key per intended operation. The key survives a transport failure, so sending the same
 * request again replays the server's outcome instead of repeating the effect. A different request,
 * or any definitive answer from the server, starts a new operation with a new key.
 */
export function useIdempotencyKey() {
    const current = useRef<{ signature: string; key: string } | null>(null);

    return {
        keyFor(signature: string) {
            if (current.current?.signature !== signature) {
                current.current = { signature, key: crypto.randomUUID() };
            }
            return current.current.key;
        },
        settle() {
            current.current = null;
        },
    };
}
