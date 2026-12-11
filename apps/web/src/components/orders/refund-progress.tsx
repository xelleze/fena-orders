import type { RefundStatus } from "@/api/types";
import { cn } from "../utils";

const STEPS = ["Requested", "Processing", "Refunded"] as const;

const REACHED: Record<RefundStatus, number> = {
    pending: 0,
    processing: 1,
    succeeded: 2,
    failed: 1,
};

export function RefundProgress({ status }: { status: RefundStatus }) {
    const reached = REACHED[status];
    const failed = status === "failed";

    return (
        <ol aria-label="Refund progress" className="grid grid-cols-3 gap-2">
            {STEPS.map((step, index) => {
                const done = index < reached || (index === reached && status === "succeeded");
                const current = index === reached && status !== "succeeded";
                const label = failed && current ? "Failed" : step;
                return (
                    <li
                        key={step}
                        aria-current={current ? "step" : undefined}
                        className="flex flex-col gap-1.5"
                    >
                        <span
                            aria-hidden="true"
                            className={cn(
                                "h-1 rounded-full",
                                done && "bg-sky-500",
                                current &&
                                    (failed
                                        ? "bg-red-500"
                                        : "bg-violet-500 motion-safe:animate-pulse"),
                                !done && !current && "bg-zinc-200",
                            )}
                        />
                        <span
                            className={cn(
                                "text-meta",
                                done || current ? "font-medium text-zinc-900" : "text-zinc-500",
                                failed && current && "text-red-700",
                            )}
                        >
                            {label}
                            <span className="sr-only">
                                {done ? " (done)" : current ? " (current)" : ""}
                            </span>
                        </span>
                    </li>
                );
            })}
        </ol>
    );
}
