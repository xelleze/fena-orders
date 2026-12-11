import { describe, expect, it } from "vitest";
import { formatMoney, renderOrderConfirmation, renderRefundConfirmation } from "./emails";

const ORDER_ID = "01a26646-1e45-73e7-90e4-1a09b846cb07";

describe("emails", () => {
    it.each([
        [0n, "GBP", "£0.00"],
        [5n, "EUR", "€0.05"],
        [123_456_789n, "GBP", "£1,234,567.89"],
        [-1_050n, "EUR", "-€10.50"],
    ] as const)("formats %s minor units of %s as %s", (minor, currency, expected) => {
        expect(formatMoney(minor, currency)).toBe(expected);
    });

    it("lists lines that add up to the subtotal, then discounts, VAT and the total paid", () => {
        const message = renderOrderConfirmation({
            orderId: ORDER_ID,
            customerName: "Ava Thompson",
            recipientEmail: "ava@example.com",
            currency: "GBP",
            vatRateBps: 2000,
            lines: [
                { name: "Oak Dining Table", quantity: 1, subtotalMinor: 49_900n },
                { name: "Noise-Cancelling Headphones", quantity: 1, subtotalMinor: 26_000n },
            ],
            totals: {
                subtotalMinor: 75_900n,
                discountMinor: 14_327n,
                shippingMinor: 0n,
                vatMinor: 12_315n,
                totalMinor: 73_888n,
            },
        });

        expect(message.subject).toBe("Order confirmed: B846CB07");
        expect(message.text).toBe(
            [
                "Hello Ava Thompson,",
                "",
                "Thank you for your payment. Order B846CB07 is confirmed.",
                "",
                "Items (excl. VAT, before discounts)",
                "1 × Oak Dining Table: £499.00",
                "1 × Noise-Cancelling Headphones: £260.00",
                "",
                "Items subtotal (excl. VAT): £759.00",
                "Discounts: -£143.27",
                "Shipping: Free",
                "VAT (20%): £123.15",
                "Total paid (incl. VAT): £738.88",
            ].join("\n"),
        );
        expect(message.html).toContain("<strong>B846CB07</strong>");
        expect(message.html).not.toContain(ORDER_ID);
    });

    it("shows a shipping fee and the VAT rate, and omits discounts when there are none", () => {
        const message = renderOrderConfirmation({
            orderId: ORDER_ID,
            customerName: "Mia Byrne",
            recipientEmail: "mia@example.ie",
            currency: "EUR",
            vatRateBps: 2300,
            lines: [{ name: "Gift Wrapping", quantity: 2, subtotalMinor: 698n }],
            totals: {
                subtotalMinor: 698n,
                discountMinor: 0n,
                shippingMinor: 799n,
                vatMinor: 345n,
                totalMinor: 1_842n,
            },
        });

        expect(message.text).toContain("2 × Gift Wrapping: €6.98");
        expect(message.text).toContain("Shipping (excl. VAT): €7.99\nVAT (23%): €3.45");
        expect(message.text).toContain("Total paid (incl. VAT): €18.42");
        expect(message.text).not.toContain("Discounts");
    });

    it("escapes snapshot text in HTML but not in plain text", () => {
        const message = renderRefundConfirmation({
            orderId: ORDER_ID,
            refundId: "refund-1",
            customerName: "Ann <b>",
            recipientEmail: "ann@example.com",
            amountMinor: 1_999n,
            currency: "GBP",
        });

        expect(message.subject).toBe("Refund completed: B846CB07");
        expect(message.html).toContain("Hello Ann &lt;b&gt;,");
        expect(message.text).toContain("Hello Ann <b>,");
        expect(message.text).toContain("We have refunded £19.99 (GBP) for order B846CB07.");
        expect(message.text).toContain("Refund reference: refund-1");
    });
});
