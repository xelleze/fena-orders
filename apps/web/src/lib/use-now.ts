import { useEffect, useState } from "react";

export function useNow(intervalMs: number, enabled = true) {
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        if (!enabled) return;
        const timer = setInterval(() => setNow(Date.now()), intervalMs);
        return () => clearInterval(timer);
    }, [intervalMs, enabled]);

    return now;
}
