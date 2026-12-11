import { PRODUCT_CATEGORIES } from "./reference";

export const UNCATEGORIZED = "uncategorized";

export const PRODUCT_CATEGORY_FILTERS = [...PRODUCT_CATEGORIES, UNCATEGORIZED] as const;
export type ProductCategoryFilter = (typeof PRODUCT_CATEGORY_FILTERS)[number];

/** Stock may be negative internally when overselling is allowed; customers never see below zero. */
export function availableQuantity(inStock: number) {
    return Math.max(inStock, 0);
}
