import type { Currency } from "@orders/domain/reference";

export type EmailMessage = { to: string; subject: string; html: string; text: string };

export type OrderEmailData = {
    orderId: string;
    customerName: string;
    recipientEmail: string;
    currency: Currency;
    lines: { name: string; quantity: number; totalMinor: bigint }[];
    totals: {
        subtotalMinor: bigint;
        discountMinor: bigint;
        shippingMinor: bigint;
        vatMinor: bigint;
        totalMinor: bigint;
    };
};

export type RefundEmailData = {
    orderId: string;
    refundId: string;
    customerName: string;
    recipientEmail: string;
    amountMinor: bigint;
    currency: Currency;
};

const SYMBOLS: Record<Currency, string> = { GBP: "£", EUR: "€" };

export function formatMoney(minor: bigint, currency: Currency) {
    const sign = minor < 0n ? "-" : "";
    const absolute = minor < 0n ? -minor : minor;
    const whole = (absolute / 100n).toLocaleString("en-GB");
    const fraction = (absolute % 100n).toString().padStart(2, "0");
    return `${sign}${SYMBOLS[currency]}${whole}.${fraction}`;
}

const HTML_ESCAPES: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
};

function escapeHtml(value: string) {
    return value.replaceAll(/[&<>"']/gu, (character) => HTML_ESCAPES[character] ?? character);
}

function htmlDocument(title: string, body: string) {
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body>${body}</body></html>`;
}

export function renderOrderConfirmation(order: OrderEmailData): EmailMessage {
    const money = (minor: bigint) => formatMoney(minor, order.currency);
    const subject = `Order confirmed: ${order.orderId}`;
    const summary: [string, bigint][] = [
        ["Subtotal", order.totals.subtotalMinor],
        ["Discount", -order.totals.discountMinor],
        ["Shipping", order.totals.shippingMinor],
        ["VAT", order.totals.vatMinor],
        ["Total paid", order.totals.totalMinor],
    ];

    const text = [
        `Hello ${order.customerName},`,
        "",
        `Thank you for your payment. Order ${order.orderId} is confirmed.`,
        "",
        ...order.lines.map((line) => `${line.quantity} × ${line.name}: ${money(line.totalMinor)}`),
        "",
        ...summary.map(([label, amount]) => `${label}: ${money(amount)}`),
    ].join("\n");

    const rows = order.lines
        .map(
            (line) =>
                `<tr><td>${line.quantity} × ${escapeHtml(line.name)}</td><td>${money(line.totalMinor)}</td></tr>`,
        )
        .join("");
    const totals = summary
        .map(([label, amount]) => `<tr><th>${label}</th><td>${money(amount)}</td></tr>`)
        .join("");
    const html = htmlDocument(
        subject,
        `<p>Hello ${escapeHtml(order.customerName)},</p>` +
            `<p>Thank you for your payment. Order <strong>${escapeHtml(order.orderId)}</strong> is confirmed.</p>` +
            `<table>${rows}</table><table>${totals}</table>`,
    );

    return { to: order.recipientEmail, subject, html, text };
}

export function renderRefundConfirmation(refund: RefundEmailData): EmailMessage {
    const amount = formatMoney(refund.amountMinor, refund.currency);
    const subject = `Refund completed: ${refund.orderId}`;
    const text = [
        `Hello ${refund.customerName},`,
        "",
        `We have refunded ${amount} (${refund.currency}) for order ${refund.orderId}.`,
        `Refund reference: ${refund.refundId}`,
    ].join("\n");
    const html = htmlDocument(
        subject,
        `<p>Hello ${escapeHtml(refund.customerName)},</p>` +
            `<p>We have refunded <strong>${amount}</strong> (${refund.currency}) for order ${escapeHtml(refund.orderId)}.</p>` +
            `<p>Refund reference: ${escapeHtml(refund.refundId)}</p>`,
    );
    return { to: refund.recipientEmail, subject, html, text };
}
