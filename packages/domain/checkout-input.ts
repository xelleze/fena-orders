import { parseCouponCode } from "./coupon";
import { CHECKOUT_LIMITS } from "./pricing-policy";

export type RequestedItem = { readonly productId: string; readonly quantity: number };
export type OrderItem = { productId: string; quantity: number };

export type ItemsIssue =
    | "empty"
    | "blank_product_id"
    | "invalid_quantity"
    | "too_many_units_of_product"
    | "too_many_products"
    | "too_many_units";

export type CouponCodesIssue = "blank_code" | "malformed_code" | "code_too_long" | "too_many_codes";

const CODE_ISSUES = {
    blank: "blank_code",
    malformed: "malformed_code",
    too_long: "code_too_long",
} as const satisfies Record<string, CouponCodesIssue>;

export function compareOrdinal(left: string, right: string) {
    if (left < right) return -1;
    return left > right ? 1 : 0;
}

/** Merges repeated product ids before any limit applies, so splitting a line cannot bypass one. */
export function consolidateItems(
    items: readonly RequestedItem[],
): { ok: true; items: OrderItem[] } | { ok: false; issue: ItemsIssue } {
    if (items.length === 0) return { ok: false, issue: "empty" };
    if (items.length > CHECKOUT_LIMITS.maxTotalUnits) return { ok: false, issue: "too_many_units" };

    const quantities = new Map<string, number>();
    for (const item of items) {
        if (item.productId.trim() === "") return { ok: false, issue: "blank_product_id" };
        if (!Number.isSafeInteger(item.quantity) || item.quantity < 1) {
            return { ok: false, issue: "invalid_quantity" };
        }
        const quantity = (quantities.get(item.productId) ?? 0) + item.quantity;
        if (quantity > CHECKOUT_LIMITS.maxQuantityPerProduct) {
            return { ok: false, issue: "too_many_units_of_product" };
        }
        quantities.set(item.productId, quantity);
    }

    if (quantities.size > CHECKOUT_LIMITS.maxDistinctProducts) {
        return { ok: false, issue: "too_many_products" };
    }
    const consolidated = [...quantities].map(([productId, quantity]) => ({ productId, quantity }));
    const totalUnits = consolidated.reduce((sum, item) => sum + item.quantity, 0);
    if (totalUnits > CHECKOUT_LIMITS.maxTotalUnits) return { ok: false, issue: "too_many_units" };

    consolidated.sort((left, right) => compareOrdinal(left.productId, right.productId));
    return { ok: true, items: consolidated };
}

/** Returns distinct normalized codes in ascending ordinal order, which is also the stacking order. */
export function normalizeCouponCodes(
    codes: readonly string[],
): { ok: true; codes: string[] } | { ok: false; issue: CouponCodesIssue } {
    const normalized = new Set<string>();
    for (const code of codes) {
        const parsed = parseCouponCode(code);
        if (!parsed.ok) return { ok: false, issue: CODE_ISSUES[parsed.issue] };
        normalized.add(parsed.code);
    }

    if (normalized.size > CHECKOUT_LIMITS.maxCouponCodes) {
        return { ok: false, issue: "too_many_codes" };
    }
    return { ok: true, codes: [...normalized].toSorted(compareOrdinal) };
}

export function hasInsufficientStock(
    product: { readonly inStock: number; readonly allowSellingWhenOutOfStock: boolean },
    quantity: number,
) {
    return !product.allowSellingWhenOutOfStock && quantity > Math.max(product.inStock, 0);
}
