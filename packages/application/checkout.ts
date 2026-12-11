import type { DB } from "@orders/db";
import type { DbError } from "@orders/db/errors";
import { findCouponsByNormalizedCodes, findRedeemedCouponIds } from "@orders/db/queries/coupons";
import { findProductsByIds } from "@orders/db/queries/products";
import {
    type CouponCodesIssue,
    consolidateItems,
    hasInsufficientStock,
    type ItemsIssue,
    normalizeCouponCodes,
    type RequestedItem,
} from "@orders/domain/checkout-input";
import {
    type CheckoutBreakdown,
    type CouponCandidate,
    calculateCheckout,
    type IgnoredCouponReason,
    type PricingLineInput,
} from "@orders/domain/checkout-pricing";
import type { ExchangeRateSnapshot } from "@orders/domain/fx";
import { needsExchangeRate, resolveUnitPrice } from "@orders/domain/price-resolution";
import { CHECKOUT_LIMITS } from "@orders/domain/pricing-policy";
import type { Currency, DeliveryCountry, ProductCategory } from "@orders/domain/reference";
import { InvalidInputError, type NotFoundError, Result, type ResultValue } from "@orders/errors";
import { checkoutFingerprint } from "./checkout-fingerprint";
import {
    CouponCombinationRejectedError,
    InsufficientStockError,
    OrderLimitExceededError,
    PriceUnavailableError,
    ProductNotFoundError,
} from "./checkout-errors";
import { findCustomerByEmail } from "./customers";
import type { ExchangeRateSource, FxUnavailableError } from "./exchange-rates";
import type { Logger } from "./logger";
import { UnsafeMinorUnitsError } from "./money";
import { type FxConversionView, toUnitPriceView } from "./prices";

export type CheckoutDependencies = { db: DB; exchangeRates: ExchangeRateSource; logger: Logger };

export type CheckoutPreviewInput = {
    email: string;
    items: readonly RequestedItem[];
    couponCodes?: readonly string[] | undefined;
};

export type LineDiscountView = {
    couponId: string;
    couponCode: string;
    couponCategory: ProductCategory | null;
    discountRateBps: number;
    position: number;
    amountBeforeMinor: number;
    discountMinor: number;
    amountAfterMinor: number;
};

export type CheckoutLineView = {
    productId: string;
    name: string;
    category: ProductCategory | null;
    quantity: number;
    unitPriceMinor: number;
    conversion: FxConversionView | null;
    subtotalMinor: number;
    discounts: LineDiscountView[];
    discountMinor: number;
    netMinor: number;
    vatMinor: number;
    totalMinor: number;
};

export type CheckoutPreview = {
    customer: { name: string; deliveryCountry: DeliveryCountry; orderCurrency: Currency };
    currency: Currency;
    deliveryCountry: DeliveryCountry;
    vatRateBps: number;
    shippingPolicy: { feeMinor: number; freeShippingThresholdMinor: number };
    lines: CheckoutLineView[];
    appliedCoupons: {
        couponId: string;
        code: string;
        category: ProductCategory | null;
        discountRateBps: number;
        position: number;
        discountMinor: number;
    }[];
    ignoredCoupons: { code: string; reason: IgnoredCouponReason }[];
    totals: {
        subtotalMinor: number;
        discountMinor: number;
        discountedSubtotalMinor: number;
        shippingMinor: number;
        shippingVatMinor: number;
        productVatMinor: number;
        vatMinor: number;
        totalMinor: number;
    };
    fingerprint: string;
};

export type CheckoutPreviewError =
    | InvalidInputError
    | NotFoundError
    | ProductNotFoundError
    | InsufficientStockError
    | PriceUnavailableError
    | CouponCombinationRejectedError
    | OrderLimitExceededError
    | FxUnavailableError
    | UnsafeMinorUnitsError
    | DbError;

const ITEMS_MESSAGES: Record<ItemsIssue, string> = {
    empty: "Add at least one product to the order.",
    blank_product_id: "Every item needs a product id.",
    invalid_quantity: "Every quantity must be a whole number of at least 1.",
    too_many_units_of_product: `Order at most ${CHECKOUT_LIMITS.maxQuantityPerProduct} units of a product.`,
    too_many_products: `Order at most ${CHECKOUT_LIMITS.maxDistinctProducts} different products.`,
    too_many_units: `Order at most ${CHECKOUT_LIMITS.maxTotalUnits} units in total.`,
};

const COUPON_MESSAGES: Record<CouponCodesIssue, string> = {
    blank_code: "Coupon codes must not be blank.",
    malformed_code:
        "Coupon codes may contain only the letters A–Z, digits, hyphens and underscores.",
    code_too_long: `Coupon codes have at most ${CHECKOUT_LIMITS.maxCouponCodeLength} characters.`,
    too_many_codes: `Use at most ${CHECKOUT_LIMITS.maxCouponCodes} different coupon codes.`,
};

async function loadCoupons(
    db: DB,
    customerId: string,
    codes: readonly string[],
): Promise<ResultValue<CouponCandidate[], DbError>> {
    if (codes.length === 0) return Result.ok([]);
    const coupons = await findCouponsByNormalizedCodes(db, codes);
    if (!coupons.ok) return coupons;
    if (coupons.value.length === 0) return Result.ok([]);

    const redeemed = await findRedeemedCouponIds(
        db,
        customerId,
        coupons.value.map((coupon) => coupon.id),
    );
    if (!redeemed.ok) return redeemed;
    const redeemedIds = new Set(redeemed.value.map((row) => row.couponId));
    return Result.ok(
        coupons.value.map((coupon) => ({
            id: coupon.id,
            code: coupon.code,
            category: coupon.category,
            discountRateBps: coupon.discountRateBps,
            expired: coupon.expired,
            redeemedByCustomer: redeemedIds.has(coupon.id),
        })),
    );
}

function toPreview(
    customer: CheckoutPreview["customer"],
    customerId: string,
    breakdown: CheckoutBreakdown,
): ResultValue<CheckoutPreview, UnsafeMinorUnitsError> {
    const lines: CheckoutLineView[] = [];
    for (const line of breakdown.lines) {
        const unitPrice = toUnitPriceView(line.price);
        if (!unitPrice.ok) return unitPrice;
        lines.push({
            productId: line.productId,
            name: line.name,
            category: line.category,
            quantity: line.quantity,
            unitPriceMinor: unitPrice.value.unitPriceMinor,
            conversion: unitPrice.value.conversion,
            subtotalMinor: Number(line.subtotalMinor),
            discounts: line.discounts.map((entry) => ({
                ...entry,
                amountBeforeMinor: Number(entry.amountBeforeMinor),
                discountMinor: Number(entry.discountMinor),
                amountAfterMinor: Number(entry.amountAfterMinor),
            })),
            discountMinor: Number(line.discountMinor),
            netMinor: Number(line.netMinor),
            vatMinor: Number(line.vatMinor),
            totalMinor: Number(line.totalMinor),
        });
    }

    const { totals } = breakdown;
    return Result.ok({
        customer,
        currency: breakdown.currency,
        deliveryCountry: breakdown.deliveryCountry,
        vatRateBps: breakdown.vatRateBps,
        shippingPolicy: {
            feeMinor: Number(breakdown.shippingPolicy.feeMinor),
            freeShippingThresholdMinor: Number(breakdown.shippingPolicy.freeShippingThresholdMinor),
        },
        lines,
        appliedCoupons: breakdown.appliedCoupons.map((coupon) => ({
            ...coupon,
            discountMinor: Number(coupon.discountMinor),
        })),
        ignoredCoupons: breakdown.ignoredCoupons.map((coupon) => ({ ...coupon })),
        totals: {
            subtotalMinor: Number(totals.subtotalMinor),
            discountMinor: Number(totals.discountMinor),
            discountedSubtotalMinor: Number(totals.discountedSubtotalMinor),
            shippingMinor: Number(totals.shippingMinor),
            shippingVatMinor: Number(totals.shippingVatMinor),
            productVatMinor: Number(totals.productVatMinor),
            vatMinor: Number(totals.vatMinor),
            totalMinor: Number(totals.totalMinor),
        },
        fingerprint: checkoutFingerprint(customerId, breakdown),
    });
}

export type PricedCheckout = {
    customer: { id: string; name: string; email: string };
    breakdown: CheckoutBreakdown;
    preview: CheckoutPreview;
};

/** Read-only: it never reserves stock, consumes coupons or creates orders. Only the FX cache may be written. */
export async function previewCheckout(
    deps: CheckoutDependencies,
    input: CheckoutPreviewInput,
): Promise<ResultValue<CheckoutPreview, CheckoutPreviewError>> {
    const priced = await priceCheckout(deps, input);
    return priced.ok ? Result.ok(priced.value.preview) : priced;
}

/** The single checkout calculation, shared by the preview and order creation. */
export async function priceCheckout(
    { db, exchangeRates, logger }: CheckoutDependencies,
    input: CheckoutPreviewInput,
): Promise<ResultValue<PricedCheckout, CheckoutPreviewError>> {
    const items = consolidateItems(input.items);
    if (!items.ok) return Result.err(new InvalidInputError(ITEMS_MESSAGES[items.issue]));
    const couponCodes = normalizeCouponCodes(input.couponCodes ?? []);
    if (!couponCodes.ok)
        return Result.err(new InvalidInputError(COUPON_MESSAGES[couponCodes.issue]));

    const customer = await findCustomerByEmail({ db }, input.email);
    if (!customer.ok) return customer;
    const { id: customerId, deliveryCountry, orderCurrency: currency } = customer.value;

    const products = await findProductsByIds(
        db,
        items.items.map((item) => item.productId),
    );
    if (!products.ok) return products;
    const productsById = new Map(products.value.map((product) => [product.id, product]));

    const orderLines = [];
    for (const item of items.items) {
        const product = productsById.get(item.productId);
        if (product === undefined) return Result.err(new ProductNotFoundError());
        if (hasInsufficientStock(product, item.quantity))
            return Result.err(new InsufficientStockError());
        const prices = { GBP: product.priceGbpMinor, EUR: product.priceEurMinor };
        if (prices.GBP === null && prices.EUR === null)
            return Result.err(new PriceUnavailableError());
        orderLines.push({ item, product, prices });
    }

    let exchangeRate: ExchangeRateSnapshot | undefined;
    if (orderLines.some((line) => needsExchangeRate(line.prices, currency))) {
        const rate = await exchangeRates.currentRate();
        if (!rate.ok) return rate;
        exchangeRate = rate.value;
    }

    const pricingLines: PricingLineInput[] = [];
    for (const { item, product, prices } of orderLines) {
        const resolution = resolveUnitPrice(prices, currency, exchangeRate);
        if (!resolution.ok) return Result.err(new PriceUnavailableError());
        pricingLines.push({
            productId: product.id,
            name: product.name,
            category: product.category,
            quantity: item.quantity,
            price: resolution.price,
        });
    }

    const coupons = await loadCoupons(db, customerId, couponCodes.codes);
    if (!coupons.ok) return coupons;

    const calculation = calculateCheckout({
        deliveryCountry,
        currency,
        lines: pricingLines,
        couponCodes: couponCodes.codes,
        coupons: coupons.value,
    });
    if (!calculation.ok) {
        const { failure } = calculation;
        logger.warn({ reason: failure.kind }, "checkout pricing rejected");
        switch (failure.kind) {
            case "coupon_combination_rejected":
                return Result.err(new CouponCombinationRejectedError());
            case "order_total_exceeded":
            case "amount_out_of_range":
                return Result.err(new OrderLimitExceededError());
            case "unit_price_out_of_range":
                return Result.err(new UnsafeMinorUnitsError());
        }
    }

    const preview = toPreview(
        { name: customer.value.name, deliveryCountry, orderCurrency: currency },
        customerId,
        calculation.breakdown,
    );
    if (!preview.ok) return preview;
    return Result.ok({
        customer: { id: customerId, name: customer.value.name, email: customer.value.email },
        breakdown: calculation.breakdown,
        preview: preview.value,
    });
}
