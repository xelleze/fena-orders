import type { DB } from "@orders/db";
import type { DbError } from "@orders/db/errors";
import { findProduct, listProductPage, type ProductRow } from "@orders/db/queries/products";
import {
    availableQuantity,
    type ProductCategoryFilter,
    UNCATEGORIZED,
} from "@orders/domain/product";
import type { ExchangeRateSnapshot } from "@orders/domain/fx";
import {
    needsExchangeRate,
    type PriceList,
    type PriceUnavailableReason,
    resolveUnitPrice,
} from "@orders/domain/price-resolution";
import { DEFAULT_DISPLAY_CURRENCY } from "@orders/domain/pricing-policy";
import type { Currency, ProductCategory } from "@orders/domain/reference";
import { InvalidInputError, NotFoundError, Result, type ResultValue } from "@orders/errors";
import type { ExchangeRateSource } from "./exchange-rates";
import type { Logger } from "./logger";
import { serializeOptionalMinorUnits, type UnsafeMinorUnitsError } from "./money";
import { toUnitPriceView, type UnitPriceView } from "./prices";
import {
    DEFAULT_PAGE_SIZE,
    decodeCursor,
    encodeCursor,
    isValidPageSize,
    MAX_PAGE_SIZE,
} from "./pagination";

export type CatalogDependencies = { db: DB; exchangeRates: ExchangeRateSource; logger: Logger };

export type DisplayPrice =
    | {
          status: "available";
          currency: Currency;
          unitPriceMinor: number;
          conversion: UnitPriceView["conversion"];
      }
    | { status: "unavailable"; currency: Currency; reason: PriceUnavailableReason };

export type ProductView = {
    id: string;
    name: string;
    shortDescription: string;
    category: ProductCategory | null;
    availableQuantity: number;
    allowSellingWhenOutOfStock: boolean;
    priceList: { gbpMinor: number | null; eurMinor: number | null };
    displayPrice: DisplayPrice;
};

export type ProductPage = { items: ProductView[]; nextCursor: string | null };

export type ListProductsInput = {
    category?: ProductCategoryFilter | undefined;
    limit?: number | undefined;
    cursor?: string | undefined;
    currency?: Currency | undefined;
};

function priceListOf(row: ProductRow): PriceList {
    return { GBP: row.priceGbpMinor, EUR: row.priceEurMinor };
}

function toDisplayPrice(
    row: ProductRow,
    currency: Currency,
    exchangeRate: ExchangeRateSnapshot | undefined,
): ResultValue<DisplayPrice, UnsafeMinorUnitsError> {
    const resolution = resolveUnitPrice(priceListOf(row), currency, exchangeRate);
    if (!resolution.ok)
        return Result.ok({ status: "unavailable", currency, reason: resolution.reason });
    const view = toUnitPriceView(resolution.price);
    return view.ok ? Result.ok({ status: "available", ...view.value }) : view;
}

function toProductView(
    row: ProductRow,
    currency: Currency,
    exchangeRate: ExchangeRateSnapshot | undefined,
): ResultValue<ProductView, UnsafeMinorUnitsError> {
    const gbpMinor = serializeOptionalMinorUnits(row.priceGbpMinor);
    if (!gbpMinor.ok) return gbpMinor;
    const eurMinor = serializeOptionalMinorUnits(row.priceEurMinor);
    if (!eurMinor.ok) return eurMinor;
    const displayPrice = toDisplayPrice(row, currency, exchangeRate);
    if (!displayPrice.ok) return displayPrice;

    return Result.ok({
        id: row.id,
        name: row.name,
        shortDescription: row.shortDescription,
        category: row.category,
        availableQuantity: availableQuantity(row.inStock),
        allowSellingWhenOutOfStock: row.allowSellingWhenOutOfStock,
        priceList: { gbpMinor: gbpMinor.value, eurMinor: eurMinor.value },
        displayPrice: displayPrice.value,
    });
}

/** A missing rate only marks the affected prices unavailable; the catalogue itself never fails on FX. */
async function exchangeRateFor(
    { exchangeRates, logger }: CatalogDependencies,
    rows: readonly ProductRow[],
    currency: Currency,
) {
    if (!rows.some((row) => needsExchangeRate(priceListOf(row), currency))) return;
    const rate = await exchangeRates.currentRate();
    if (rate.ok) return rate.value;
    logger.warn({ errorCode: rate.error.code }, "catalogue prices shown without conversion");
}

function toCategoryCondition(filter: ProductCategoryFilter | undefined) {
    return filter === UNCATEGORIZED ? null : filter;
}

export async function listProducts(
    deps: CatalogDependencies,
    input: ListProductsInput,
): Promise<ResultValue<ProductPage, InvalidInputError | DbError | UnsafeMinorUnitsError>> {
    const limit = input.limit ?? DEFAULT_PAGE_SIZE;
    if (!isValidPageSize(limit)) {
        return Result.err(
            new InvalidInputError(`The page size must be an integer from 1 to ${MAX_PAGE_SIZE}.`),
        );
    }

    let afterId: string | undefined;
    if (input.cursor !== undefined) {
        const decoded = decodeCursor(input.cursor);
        if (!decoded.ok) return decoded;
        afterId = decoded.value;
    }

    const rows = await listProductPage(deps.db, {
        category: toCategoryCondition(input.category),
        afterId,
        limit: limit + 1,
    });
    if (!rows.ok) return rows;

    const pageRows = rows.value.slice(0, limit);
    const currency = input.currency ?? DEFAULT_DISPLAY_CURRENCY;
    const exchangeRate = await exchangeRateFor(deps, pageRows, currency);
    const items: ProductView[] = [];
    for (const row of pageRows) {
        const view = toProductView(row, currency, exchangeRate);
        if (!view.ok) return view;
        items.push(view.value);
    }

    const last = pageRows.at(-1);
    const hasMore = rows.value.length > limit;
    return Result.ok({ items, nextCursor: hasMore && last ? encodeCursor(last.id) : null });
}

export async function getProduct(
    deps: CatalogDependencies,
    id: string,
    displayCurrency: Currency = DEFAULT_DISPLAY_CURRENCY,
): Promise<
    ResultValue<ProductView, InvalidInputError | NotFoundError | DbError | UnsafeMinorUnitsError>
> {
    if (id.trim() === "")
        return Result.err(new InvalidInputError("The product id must not be blank."));

    const row = await findProduct(deps.db, id);
    if (!row.ok) return row;
    if (row.value === undefined) return Result.err(new NotFoundError());
    const exchangeRate = await exchangeRateFor(deps, [row.value], displayCurrency);
    return toProductView(row.value, displayCurrency, exchangeRate);
}
