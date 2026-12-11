import { convertMinorUnits, type ExchangeRateSnapshot, type FxDirection, fxDirection } from "./fx";
import type { Currency } from "./reference";

export type PriceList = Readonly<Record<Currency, bigint | null>>;

export type ResolvedUnitPrice =
    | { readonly kind: "explicit"; readonly currency: Currency; readonly unitPriceMinor: bigint }
    | {
          readonly kind: "converted";
          readonly currency: Currency;
          readonly unitPriceMinor: bigint;
          readonly sourceCurrency: Currency;
          readonly sourceUnitPriceMinor: bigint;
          readonly direction: FxDirection;
          readonly exchangeRate: ExchangeRateSnapshot;
      };

export type PriceUnavailableReason = "no_price" | "fx_unavailable";

export type PriceResolution =
    | { readonly ok: true; readonly price: ResolvedUnitPrice }
    | { readonly ok: false; readonly reason: PriceUnavailableReason };

function otherCurrency(currency: Currency): Currency {
    return currency === "GBP" ? "EUR" : "GBP";
}

export function needsExchangeRate(prices: PriceList, currency: Currency) {
    return prices[currency] === null && prices[otherCurrency(currency)] !== null;
}

export function resolveUnitPrice(
    prices: PriceList,
    currency: Currency,
    exchangeRate?: ExchangeRateSnapshot,
): PriceResolution {
    const explicit = prices[currency];
    if (explicit !== null) {
        return { ok: true, price: { kind: "explicit", currency, unitPriceMinor: explicit } };
    }

    const sourceCurrency = otherCurrency(currency);
    const sourceUnitPriceMinor = prices[sourceCurrency];
    if (sourceUnitPriceMinor === null) return { ok: false, reason: "no_price" };
    if (exchangeRate === undefined) return { ok: false, reason: "fx_unavailable" };

    const direction = fxDirection(sourceCurrency, currency);
    return {
        ok: true,
        price: {
            kind: "converted",
            currency,
            unitPriceMinor: convertMinorUnits(sourceUnitPriceMinor, exchangeRate.rate, direction),
            sourceCurrency,
            sourceUnitPriceMinor,
            direction,
            exchangeRate,
        },
    };
}
