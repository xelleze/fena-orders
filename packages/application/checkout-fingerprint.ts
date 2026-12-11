import { createHash } from "node:crypto";
import type { CheckoutBreakdown } from "@orders/domain/checkout-pricing";
import { formatDecimal } from "@orders/domain/decimal";
import { PRICING_ALGORITHM_VERSION } from "@orders/domain/pricing-policy";

const CHECKOUT_FINGERPRINT_VERSION = "v2";

function compareKeys(left: string, right: string) {
    if (left < right) return -1;
    return left > right ? 1 : 0;
}

/** Sorted keys, no whitespace, bigints as decimal strings: equal values always yield equal text. */
export function canonicalJson(value: unknown): string {
    if (typeof value === "bigint") return JSON.stringify(value.toString());
    if (typeof value === "number") {
        if (!Number.isSafeInteger(value))
            throw new RangeError("canonical numbers must be safe integers");
        return String(value);
    }
    if (value === null || typeof value === "string" || typeof value === "boolean") {
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
    if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) {
        throw new TypeError("canonical values must be plain JSON data");
    }

    const entries = Object.entries(value)
        .toSorted(([left], [right]) => compareKeys(left, right))
        .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`);
    return `{${entries.join(",")}}`;
}

/**
 * Detects a change in anything that determines what the customer would pay. It is an integrity
 * check for a later confirmation step, not a secret or an authorization token: anyone can
 * recompute it from the same inputs.
 */
export function checkoutFingerprint(customerId: string, breakdown: CheckoutBreakdown) {
    const canonical = canonicalJson({
        algorithm: `checkout-fingerprint/${CHECKOUT_FINGERPRINT_VERSION}`,
        pricingAlgorithm: PRICING_ALGORITHM_VERSION,
        customerId,
        deliveryCountry: breakdown.deliveryCountry,
        currency: breakdown.currency,
        policy: {
            vatRateBps: breakdown.vatRateBps,
            shippingFeeMinor: breakdown.shippingPolicy.feeMinor,
            freeShippingThresholdMinor: breakdown.shippingPolicy.freeShippingThresholdMinor,
        },
        lines: breakdown.lines.map((line) => ({
            productId: line.productId,
            quantity: line.quantity,
            unitPriceMinor: line.price.unitPriceMinor,
            price:
                line.price.kind === "explicit"
                    ? { kind: "explicit" }
                    : {
                          kind: "converted",
                          sourceCurrency: line.price.sourceCurrency,
                          sourceUnitPriceMinor: line.price.sourceUnitPriceMinor,
                          exchangeRate: formatDecimal(line.price.exchangeRate.rate),
                          direction: line.price.direction,
                      },
            subtotalMinor: line.subtotalMinor,
            discounts: line.discounts.map((entry) => ({
                couponId: entry.couponId,
                couponCode: entry.couponCode,
                discountRateBps: entry.discountRateBps,
                position: entry.position,
                amountBeforeMinor: entry.amountBeforeMinor,
                discountMinor: entry.discountMinor,
                amountAfterMinor: entry.amountAfterMinor,
            })),
            discountMinor: line.discountMinor,
            netMinor: line.netMinor,
            vatMinor: line.vatMinor,
            totalMinor: line.totalMinor,
        })),
        appliedCoupons: breakdown.appliedCoupons.map((coupon) => ({
            couponId: coupon.couponId,
            code: coupon.code,
            category: coupon.category,
            discountRateBps: coupon.discountRateBps,
            position: coupon.position,
            discountMinor: coupon.discountMinor,
        })),
        ignoredCoupons: breakdown.ignoredCoupons.map((coupon) => ({
            code: coupon.code,
            reason: coupon.reason,
        })),
        totals: { ...breakdown.totals },
    });

    const digest = createHash("sha256").update(canonical, "utf8").digest("hex");
    return `${CHECKOUT_FINGERPRINT_VERSION}:${digest}`;
}
