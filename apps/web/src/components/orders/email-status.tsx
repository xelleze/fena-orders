import type { Notification } from "@/api/types";
import { formatDateTime } from "@/lib/format";
import { NOTIFICATION_STATUS, NOTIFICATION_TYPE } from "@/lib/status";
import { Badge } from "../badge";

const CUSTOMER_MESSAGES: Record<Notification["status"], (email: string) => string> = {
    pending: (email) => `We're about to email ${email}.`,
    processing: (email) => `Sending to ${email}…`,
    sent: (email) => `Sent to ${email}.`,
    failed: (email) =>
        `We couldn't email ${email}. Your order is unaffected, and our team can resend it.`,
};

/** Customer-facing delivery status for one confirmation email. */
export function EmailStatus({ notification }: { notification: Notification }) {
    const status = NOTIFICATION_STATUS[notification.status];
    return (
        <div
            className="flex flex-col gap-1 rounded-tile bg-zinc-50 px-4 py-3"
            data-testid={`email-${notification.type}`}
        >
            <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-zinc-900">
                    {NOTIFICATION_TYPE[notification.type]} email
                </span>
                <Badge tone={status.tone}>{status.label}</Badge>
            </div>
            <p className="text-meta text-zinc-600" aria-live="polite">
                {CUSTOMER_MESSAGES[notification.status](notification.recipientEmail)}
                {notification.sentAt && ` ${formatDateTime(notification.sentAt)}.`}
            </p>
        </div>
    );
}
