import type { EmailProvider, EmailSendResult } from "@orders/application/notifications";
import type { DB } from "@orders/db";
import { recordEmailDelivery } from "@orders/db/queries/notifications";

/**
 * Deterministic test behaviour, chosen by a tag in the recipient's local part, e.g.
 * `ann+email-flaky@example.com`. It depends only on the persisted attempt number, so it is the
 * same after a worker restart. Any other recipient succeeds.
 */
function scenarioOutcome(recipient: string, attempt: number): EmailSendResult | "hang" | "send" {
    const tag = /\+(email-[a-z]+)@/u.exec(recipient)?.[1];
    switch (tag) {
        case "email-bounce":
            return { status: "permanent_failure", code: "recipient_rejected" };
        case "email-down":
            return { status: "temporary_failure", code: "provider_unavailable" };
        case "email-flaky":
            return attempt <= 2
                ? { status: "temporary_failure", code: "provider_unavailable" }
                : "send";
        case "email-timeout":
            return attempt === 1 ? "hang" : "send";
        default:
            return "send";
    }
}

function waitForAbort(signal: AbortSignal) {
    return new Promise<never>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
}

/**
 * Stands in for an email service. Accepted messages are kept in `email_deliveries`, one per
 * notification id, which is the provider's durable idempotency record: a repeated send returns
 * the original delivery instead of sending again.
 */
export function createSimulatedEmailProvider(db: DB): EmailProvider {
    return {
        id: "simulated",
        async send({ notificationId, attempt, message }, signal) {
            const outcome = scenarioOutcome(message.to, attempt);
            if (outcome === "hang") return waitForAbort(signal);
            if (outcome !== "send") return outcome;

            const delivered = await recordEmailDelivery(db, {
                notificationId,
                providerReference: `sim_email_${notificationId}`,
                subject: message.subject,
                htmlBody: message.html,
                textBody: message.text,
            });
            if (!delivered.ok) return { status: "temporary_failure", code: "provider_error" };
            return {
                status: "sent",
                reference: delivered.value.providerReference,
                duplicate: delivered.value.duplicate,
            };
        },
    };
}
