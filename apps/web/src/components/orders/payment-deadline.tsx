import { useEffect, useEffectEvent } from "react";
import { formatCountdown, formatTime } from "@/lib/format";
import { useNow } from "@/lib/use-now";
import { cn } from "../utils";

export function PaymentDeadline({
    createdAt,
    expiresAt,
    clockOffsetMs,
    onElapsed,
}: {
    createdAt: string;
    expiresAt: string;
    clockOffsetMs: number;
    onElapsed: () => void;
}) {
    const now = useNow(1000) + clockOffsetMs;
    const deadline = Date.parse(expiresAt);
    const remaining = deadline - now;
    const elapsed = remaining <= 0;
    const fraction = Math.max(0, Math.min(1, remaining / (deadline - Date.parse(createdAt))));
    const urgent = remaining < 2 * 60 * 1000;
    const notifyElapsed = useEffectEvent(onElapsed);

    useEffect(() => {
        if (elapsed) notifyElapsed();
    }, [elapsed]);

    return (
        <div className="flex flex-col gap-3">
            <div className="flex items-end justify-between gap-4">
                <div className="flex flex-col">
                    <span className="text-meta text-zinc-500">Time left to pay</span>
                    <span
                        role="timer"
                        aria-label={`Time left to pay: ${formatCountdown(remaining)}`}
                        className={cn(
                            "font-mono text-3xl font-semibold tracking-tight tabular-nums",
                            urgent ? "text-red-700" : "text-zinc-950",
                        )}
                        data-testid="payment-countdown"
                    >
                        {formatCountdown(remaining)}
                    </span>
                </div>
                <span className="text-right text-meta text-zinc-500">
                    Deadline{" "}
                    <time dateTime={expiresAt} className="font-medium text-zinc-700">
                        {formatTime(expiresAt)}
                    </time>
                </span>
            </div>
            <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-zinc-100">
                <div
                    className={cn(
                        "h-full rounded-full transition-[width] duration-1000 ease-linear",
                        urgent ? "bg-red-500" : "bg-zinc-900",
                    )}
                    style={{ width: `${fraction * 100}%` }}
                />
            </div>
            {elapsed && (
                <p role="status" className="text-meta text-zinc-600">
                    The deadline has passed. Checking the order’s status…
                </p>
            )}
        </div>
    );
}
