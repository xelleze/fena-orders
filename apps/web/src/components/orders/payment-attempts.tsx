import type { OrderDetails } from "@/api/types";
import { formatDateTime } from "@/lib/format";
import { Badge } from "../badge";

const FAILURE_LABELS: Record<string, string> = { card_declined: "Card declined" };

export function PaymentAttempts({ attempts }: { attempts: OrderDetails["paymentAttempts"] }) {
    if (attempts.length === 0) {
        return <p className="text-meta text-zinc-500">No payment attempts yet.</p>;
    }
    return (
        <ol aria-label="Payment attempts" className="flex flex-col gap-2">
            {attempts.map((attempt, index) => (
                <li
                    key={attempt.id}
                    className="flex flex-wrap items-center justify-between gap-2 text-meta"
                >
                    <span className="flex items-center gap-2 text-zinc-700">
                        <span className="text-zinc-400 tabular-nums">#{index + 1}</span>
                        <Badge tone={attempt.status === "succeeded" ? "success" : "danger"}>
                            {attempt.status === "succeeded" ? "Succeeded" : "Declined"}
                        </Badge>
                        {attempt.failureCode && (
                            <span className="text-zinc-500">
                                {FAILURE_LABELS[attempt.failureCode] ?? attempt.failureCode}
                            </span>
                        )}
                    </span>
                    <time dateTime={attempt.attemptedAt} className="text-zinc-500 tabular-nums">
                        {formatDateTime(attempt.attemptedAt)}
                    </time>
                </li>
            ))}
        </ol>
    );
}
