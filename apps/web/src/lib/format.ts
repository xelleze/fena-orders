import type { Currency, DeliveryCountry } from "@/api/types";

const moneyFormats = new Map<Currency, Intl.NumberFormat>();

export function formatMoney(minor: number, currency: Currency) {
    let format = moneyFormats.get(currency);
    if (format === undefined) {
        format = new Intl.NumberFormat("en-GB", { style: "currency", currency });
        moneyFormats.set(currency, format);
    }
    return format.format(minor / 100);
}

export function formatPercent(basisPoints: number) {
    return `${basisPoints / 100}%`;
}

const dateTimeFormat = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
});

const dateFormat = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
});

const timeFormat = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

export function formatDateTime(iso: string) {
    return dateTimeFormat.format(new Date(iso));
}

export function formatDate(iso: string) {
    return dateFormat.format(new Date(iso));
}

export function formatTime(iso: string) {
    return timeFormat.format(new Date(iso));
}

export function formatCountdown(remainingMs: number) {
    const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

/** UUIDv7 ids share their leading timestamp, so the random tail tells orders apart. */
export function orderReference(id: string) {
    return id.replaceAll("-", "").slice(-8).toUpperCase();
}

export const COUNTRY_NAMES: Record<DeliveryCountry, string> = {
    GB: "United Kingdom",
    IE: "Ireland",
};

export const CURRENCY_LABELS: Record<Currency, string> = {
    GBP: "GBP £",
    EUR: "EUR €",
};
