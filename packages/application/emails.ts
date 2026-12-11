import { orderReference } from "@orders/domain/order";
import type { Currency } from "@orders/domain/reference";

export type EmailMessage = { to: string; subject: string; html: string; text: string };

export type OrderEmailData = {
    orderId: string;
    customerName: string;
    recipientEmail: string;
    currency: Currency;
    vatRateBps: number;
    lines: { name: string; quantity: number; subtotalMinor: bigint }[];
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

function formatRate(bps: number) {
    return `${bps / 100}%`;
}

export function renderOrderConfirmation(order: OrderEmailData): EmailMessage {
    const money = (minor: bigint) => formatMoney(minor, order.currency);
    const reference = orderReference(order.orderId);
    const subject = `Order confirmed: ${reference}`;
    const { subtotalMinor, discountMinor, shippingMinor, vatMinor, totalMinor } = order.totals;
    const summary: [string, string][] = [["Items subtotal (excl. VAT)", money(subtotalMinor)]];
    if (discountMinor > 0n) summary.push(["Discounts", money(-discountMinor)]);
    summary.push(
        shippingMinor > 0n ? ["Shipping (excl. VAT)", money(shippingMinor)] : ["Shipping", "Free"],
        [`VAT (${formatRate(order.vatRateBps)})`, money(vatMinor)],
        ["Total paid (incl. VAT)", money(totalMinor)],
    );
    const lines: [string, string][] = order.lines.map((line) => [
        `${line.quantity} × ${line.name}`,
        money(line.subtotalMinor),
    ]);

    const text = [
        `Hello ${order.customerName},`,
        "",
        `Thank you for your payment. Order ${reference} is confirmed.`,
        "",
        "Items (excl. VAT, before discounts)",
        ...lines.map(([label, amount]) => `${label}: ${amount}`),
        "",
        ...summary.map(([label, amount]) => `${label}: ${amount}`),
    ].join("\n");

    const row = ([label, amount]: [string, string], cell: "td" | "th") =>
        `<tr><${cell} align="left">${escapeHtml(label)}</${cell}><td align="right">${amount}</td></tr>`;
    const html = htmlDocument(
        subject,
        `<p>Hello ${escapeHtml(order.customerName)},</p>` +
            `<p>Thank you for your payment. Order <strong>${reference}</strong> is confirmed.</p>` +
            `<table><caption align="left">Items (excl. VAT, before discounts)</caption>${lines.map((line) => row(line, "td")).join("")}</table>` +
            `<table>${summary.map((line) => row(line, "th")).join("")}</table>`,
    );

    return { to: order.recipientEmail, subject, html, text };
}

export function renderRefundConfirmation(refund: RefundEmailData): EmailMessage {
    const amount = formatMoney(refund.amountMinor, refund.currency);
    const reference = orderReference(refund.orderId);
    const subject = `Refund completed: ${reference}`;
    const text = [
        `Hello ${refund.customerName},`,
        "",
        `We have refunded ${amount} (${refund.currency}) for order ${reference}.`,
        `Refund reference: ${refund.refundId}`,
    ].join("\n");
    const html = htmlDocument(
        subject,
        `<p>Hello ${escapeHtml(refund.customerName)},</p>` +
            `<p>We have refunded <strong>${amount}</strong> (${refund.currency}) for order ${reference}.</p>` +
            `<p>Refund reference: ${escapeHtml(refund.refundId)}</p>`,
    );
    return { to: refund.recipientEmail, subject, html, text };
}
