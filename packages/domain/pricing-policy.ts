import { MAX_COUPON_CODE_LENGTH } from "./coupon";
import type { Currency, DeliveryCountry } from "./reference";

export const VAT_RATE_BPS: Readonly<Record<DeliveryCountry, number>> = { GB: 2_000, IE: 2_300 };

export const SHIPPING_FEE_MINOR: Readonly<
    Record<DeliveryCountry, Readonly<Record<Currency, bigint>>>
> = {
    GB: { GBP: 499n, EUR: 599n },
    IE: { GBP: 699n, EUR: 799n },
};

export const FREE_SHIPPING_THRESHOLD_MINOR: Readonly<Record<Currency, bigint>> = {
    GBP: 10_000n,
    EUR: 12_000n,
};

export const MAX_ORDER_TOTAL_MINOR = 10_000_000n;

export const CHECKOUT_LIMITS = {
    maxQuantityPerProduct: 100,
    maxDistinctProducts: 50,
    maxTotalUnits: 1_000,
    maxCouponCodes: 5,
    maxCouponCodeLength: MAX_COUPON_CODE_LENGTH,
} as const;

/** Changes whenever a rule changes what the same inputs cost; 2 ignores coupons with no monetary benefit. */
export const PRICING_ALGORITHM_VERSION = 2;

export const DEFAULT_DISPLAY_CURRENCY: Currency = "GBP";
