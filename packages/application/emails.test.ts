import { describe, expect, it } from "vitest";
import { formatMoney, renderRefundConfirmation } from "./emails";

describe("emails", () => {
    it.each([
        [0n, "GBP", "£0.00"],
        [5n, "EUR", "€0.05"],
        [123_456_789n, "GBP", "£1,234,567.89"],
        [-1_050n, "EUR", "-€10.50"],
    ] as const)("formats %s minor units of %s as %s", (minor, currency, expected) => {
        expect(formatMoney(minor, currency)).toBe(expected);
    });

    it("escapes snapshot text in HTML but not in plain text", () => {
        const message = renderRefundConfirmation({
            orderId: "order-1",
            refundId: "refund-1",
            customerName: "Ann <b>",
            recipientEmail: "ann@example.com",
            amountMinor: 1_999n,
            currency: "GBP",
        });

        expect(message.html).toContain("Hello Ann &lt;b&gt;,");
        expect(message.text).toContain("Hello Ann <b>,");
        expect(message.text).toContain("We have refunded £19.99 (GBP) for order order-1.");
        expect(message.text).toContain("Refund reference: refund-1");
    });
});
