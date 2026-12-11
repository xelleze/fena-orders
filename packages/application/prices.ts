import { formatDecimal } from "@orders/domain/decimal";
import { type FxDirection, utcDateText } from "@orders/domain/fx";
import type { ResolvedUnitPrice } from "@orders/domain/price-resolution";
import type { Currency } from "@orders/domain/reference";
import { Result, type ResultValue } from "@orders/errors";
import { serializeMinorUnits, type UnsafeMinorUnitsError } from "./money";

export type FxConversionView = {
    sourceCurrency: Currency;
    sourceUnitPriceMinor: number;
    /** Exact decimal text: units of the quote currency (EUR) per one unit of the base (GBP). */
    exchangeRate: string;
    direction: FxDirection;
    provider: string;
    observedOn: string;
};

export type UnitPriceView = {
    currency: Currency;
    unitPriceMinor: number;
    conversion: FxConversionView | null;
};

export function toUnitPriceView(
    price: ResolvedUnitPrice,
): ResultValue<UnitPriceView, UnsafeMinorUnitsError> {
    const unitPriceMinor = serializeMinorUnits(price.unitPriceMinor);
    if (!unitPriceMinor.ok) return unitPriceMinor;
    if (price.kind === "explicit") {
        return Result.ok({
            currency: price.currency,
            unitPriceMinor: unitPriceMinor.value,
            conversion: null,
        });
    }

    const sourceUnitPriceMinor = serializeMinorUnits(price.sourceUnitPriceMinor);
    if (!sourceUnitPriceMinor.ok) return sourceUnitPriceMinor;
    return Result.ok({
        currency: price.currency,
        unitPriceMinor: unitPriceMinor.value,
        conversion: {
            sourceCurrency: price.sourceCurrency,
            sourceUnitPriceMinor: sourceUnitPriceMinor.value,
            exchangeRate: formatDecimal(price.exchangeRate.rate),
            direction: price.direction,
            provider: price.exchangeRate.provider,
            observedOn: utcDateText(price.exchangeRate.observedAt),
        },
    });
}
