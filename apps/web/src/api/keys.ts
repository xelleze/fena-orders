import type { Currency, ProductCategoryFilter } from "./types";

export const catalogKeys = {
    all: ["products"] as const,
    list: (filters: { category: ProductCategoryFilter; currency: Currency }) =>
        [...catalogKeys.all, "list", filters] as const,
    detail: (id: string, currency: Currency) =>
        [...catalogKeys.all, "detail", id, currency] as const,
};

export const checkoutKeys = {
    preview: (request: { email: string; items: unknown; couponCodes: readonly string[] }) =>
        ["checkout", "preview", request] as const,
};

export const orderKeys = {
    all: ["orders"] as const,
    lists: () => [...orderKeys.all, "list"] as const,
    list: (filters: { status: string | undefined; search: string | undefined }) =>
        [...orderKeys.lists(), filters] as const,
    detail: (id: string) => [...orderKeys.all, "detail", id] as const,
};
