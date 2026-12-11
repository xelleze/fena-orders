import { compareOrdinal } from "./checkout-input";
import { basisPointsOf, isSerializableMinorUnits } from "./money";
import type { ResolvedUnitPrice } from "./price-resolution";
import {
    FREE_SHIPPING_THRESHOLD_MINOR,
    MAX_ORDER_TOTAL_MINOR,
    SHIPPING_FEE_MINOR,
    VAT_RATE_BPS,
} from "./pricing-policy";
import {
    BASIS_POINTS_PER_WHOLE,
    type Currency,
    type DeliveryCountry,
    type ProductCategory,
} from "./reference";

export type PricingLineInput = {
    readonly productId: string;
    readonly name: string;
    readonly category: ProductCategory | null;
    readonly quantity: number;
    readonly price: ResolvedUnitPrice;
};

export type CouponCandidate = {
    readonly id: string;
    readonly code: string;
    readonly category: ProductCategory | null;
    readonly discountRateBps: number;
    readonly expired: boolean;
    readonly redeemedByCustomer: boolean;
};

export type CheckoutPricingInput = {
    readonly deliveryCountry: DeliveryCountry;
    readonly currency: Currency;
    readonly lines: readonly PricingLineInput[];
    /** Normalized, distinct and in ascending ordinal order. */
    readonly couponCodes: readonly string[];
    readonly coupons: readonly CouponCandidate[];
};

export type LineCouponDiscount = {
    readonly couponId: string;
    readonly couponCode: string;
    readonly couponCategory: ProductCategory | null;
    readonly discountRateBps: number;
    readonly position: number;
    readonly amountBeforeMinor: bigint;
    readonly discountMinor: bigint;
    readonly amountAfterMinor: bigint;
};

export type PricedLine = PricingLineInput & {
    readonly subtotalMinor: bigint;
    readonly discounts: readonly LineCouponDiscount[];
    readonly discountMinor: bigint;
    readonly netMinor: bigint;
    readonly vatMinor: bigint;
    readonly totalMinor: bigint;
};

export type AppliedCoupon = {
    readonly couponId: string;
    readonly code: string;
    readonly category: ProductCategory | null;
    readonly discountRateBps: number;
    readonly position: number;
    readonly discountMinor: bigint;
};

export type IgnoredCouponReason =
    | "unknown"
    | "expired"
    | "invalid_rate"
    | "already_redeemed"
    | "no_matching_products"
    | "no_monetary_benefit";

export type IgnoredCoupon = { readonly code: string; readonly reason: IgnoredCouponReason };

export type CheckoutTotals = {
    readonly subtotalMinor: bigint;
    readonly discountMinor: bigint;
    readonly discountedSubtotalMinor: bigint;
    readonly shippingMinor: bigint;
    readonly shippingVatMinor: bigint;
    readonly productVatMinor: bigint;
    readonly vatMinor: bigint;
    readonly totalMinor: bigint;
};

export type CheckoutBreakdown = {
    readonly deliveryCountry: DeliveryCountry;
    readonly currency: Currency;
    readonly vatRateBps: number;
    readonly shippingPolicy: {
        readonly feeMinor: bigint;
        readonly freeShippingThresholdMinor: bigint;
    };
    readonly lines: readonly PricedLine[];
    readonly appliedCoupons: readonly AppliedCoupon[];
    readonly ignoredCoupons: readonly IgnoredCoupon[];
    readonly totals: CheckoutTotals;
};

export type CheckoutPricingFailure =
    | { readonly kind: "unit_price_out_of_range"; readonly productId: string }
    | { readonly kind: "amount_out_of_range" }
    | { readonly kind: "coupon_combination_rejected"; readonly productId: string }
    | { readonly kind: "order_total_exceeded" };

function couponMatches(category: ProductCategory | null, line: PricingLineInput) {
    return category === null || category === line.category;
}

function isValidRate(discountRateBps: number) {
    return (
        Number.isInteger(discountRateBps) &&
        discountRateBps > 0 &&
        discountRateBps < BASIS_POINTS_PER_WHOLE
    );
}

function ignoredReason(
    coupon: CouponCandidate | undefined,
    lines: readonly PricingLineInput[],
): IgnoredCouponReason | undefined {
    if (coupon === undefined) return "unknown";
    if (coupon.expired) return "expired";
    if (!isValidRate(coupon.discountRateBps)) return "invalid_rate";
    if (coupon.redeemedByCustomer) return "already_redeemed";
    if (!lines.some((line) => couponMatches(coupon.category, line))) return "no_matching_products";
    return undefined;
}

function classifyCoupons(input: CheckoutPricingInput) {
    const byCode = new Map(input.coupons.map((coupon) => [coupon.code, coupon]));
    const eligible: CouponCandidate[] = [];
    const ignored: IgnoredCoupon[] = [];

    for (const code of input.couponCodes.toSorted(compareOrdinal)) {
        const coupon = byCode.get(code);
        const reason = ignoredReason(coupon, input.lines);
        if (reason !== undefined) ignored.push({ code, reason });
        else if (coupon !== undefined) eligible.push(coupon);
    }
    return { eligible, ignored };
}

function priceLine(
    line: PricingLineInput,
    coupons: readonly CouponCandidate[],
    vatRateBps: number,
): PricedLine {
    const subtotalMinor = line.price.unitPriceMinor * BigInt(line.quantity);
    const discounts: LineCouponDiscount[] = [];
    let remaining = subtotalMinor;

    for (const coupon of coupons) {
        if (!couponMatches(coupon.category, line)) continue;
        const discountMinor = basisPointsOf(remaining, coupon.discountRateBps);
        discounts.push({
            couponId: coupon.id,
            couponCode: coupon.code,
            couponCategory: coupon.category,
            discountRateBps: coupon.discountRateBps,
            position: discounts.length + 1,
            amountBeforeMinor: remaining,
            discountMinor,
            amountAfterMinor: remaining - discountMinor,
        });
        remaining -= discountMinor;
    }

    const vatMinor = basisPointsOf(remaining, vatRateBps);
    return {
        ...line,
        subtotalMinor,
        discounts,
        discountMinor: subtotalMinor - remaining,
        netMinor: remaining,
        vatMinor,
        totalMinor: remaining + vatMinor,
    };
}

function sum(values: readonly bigint[]) {
    return values.reduce((total, value) => total + value, 0n);
}

export function calculateCheckout(
    input: CheckoutPricingInput,
): { ok: true; breakdown: CheckoutBreakdown } | { ok: false; failure: CheckoutPricingFailure } {
    for (const line of input.lines) {
        const prices = [line.price.unitPriceMinor];
        if (line.price.kind === "converted") prices.push(line.price.sourceUnitPriceMinor);
        if (!prices.every((amount) => isSerializableMinorUnits(amount))) {
            return {
                ok: false,
                failure: { kind: "unit_price_out_of_range", productId: line.productId },
            };
        }
    }

    const vatRateBps = VAT_RATE_BPS[input.deliveryCountry];
    const classified = classifyCoupons(input);
    const provisional = input.lines.map((line) => priceLine(line, classified.eligible, vatRateBps));

    const fullyDiscounted = provisional.find(
        (line) => line.subtotalMinor > 0n && line.netMinor === 0n,
    );
    if (fullyDiscounted !== undefined) {
        return {
            ok: false,
            failure: { kind: "coupon_combination_rejected", productId: fullyDiscounted.productId },
        };
    }

    const discountOf = (lines: readonly PricedLine[], couponId: string) =>
        sum(
            lines.flatMap((line) =>
                line.discounts
                    .filter((entry) => entry.couponId === couponId)
                    .map((entry) => entry.discountMinor),
            ),
        );

    // A coupon that discounts nothing leaves every remaining amount unchanged, so dropping it and
    // recalculating changes no other coupon's discount, only the per-line positions.
    const beneficial = classified.eligible.filter(
        (coupon) => discountOf(provisional, coupon.id) > 0n,
    );
    const lines =
        beneficial.length === classified.eligible.length
            ? provisional
            : input.lines.map((line) => priceLine(line, beneficial, vatRateBps));
    const ignored = [
        ...classified.ignored,
        ...classified.eligible
            .filter((coupon) => !beneficial.includes(coupon))
            .map((coupon) => ({ code: coupon.code, reason: "no_monetary_benefit" as const })),
    ].toSorted((left, right) => compareOrdinal(left.code, right.code));

    const appliedCoupons = beneficial.map((coupon, index) => ({
        couponId: coupon.id,
        code: coupon.code,
        category: coupon.category,
        discountRateBps: coupon.discountRateBps,
        position: index + 1,
        discountMinor: discountOf(lines, coupon.id),
    }));

    const subtotalMinor = sum(lines.map((line) => line.subtotalMinor));
    const discountMinor = sum(lines.map((line) => line.discountMinor));
    const discountedSubtotalMinor = subtotalMinor - discountMinor;
    const feeMinor = SHIPPING_FEE_MINOR[input.deliveryCountry][input.currency];
    const freeShippingThresholdMinor = FREE_SHIPPING_THRESHOLD_MINOR[input.currency];
    const shippingMinor = discountedSubtotalMinor >= freeShippingThresholdMinor ? 0n : feeMinor;
    const shippingVatMinor = basisPointsOf(shippingMinor, vatRateBps);
    const productVatMinor = sum(lines.map((line) => line.vatMinor));
    const vatMinor = productVatMinor + shippingVatMinor;
    const totalMinor = discountedSubtotalMinor + shippingMinor + vatMinor;

    const amounts = [
        subtotalMinor,
        totalMinor,
        ...lines.flatMap((line) => [line.subtotalMinor, line.totalMinor]),
    ];
    if (!amounts.every((amount) => isSerializableMinorUnits(amount))) {
        return { ok: false, failure: { kind: "amount_out_of_range" } };
    }
    if (totalMinor > MAX_ORDER_TOTAL_MINOR)
        return { ok: false, failure: { kind: "order_total_exceeded" } };

    return {
        ok: true,
        breakdown: {
            deliveryCountry: input.deliveryCountry,
            currency: input.currency,
            vatRateBps,
            shippingPolicy: { feeMinor, freeShippingThresholdMinor },
            lines,
            appliedCoupons,
            ignoredCoupons: ignored,
            totals: {
                subtotalMinor,
                discountMinor,
                discountedSubtotalMinor,
                shippingMinor,
                shippingVatMinor,
                productVatMinor,
                vatMinor,
                totalMinor,
            },
        },
    };
}
