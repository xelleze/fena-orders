import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { api } from "./client";
import { retryTransportErrors } from "./error-utils";
import { catalogKeys } from "./keys";
import type { Currency, ProductCategoryFilter } from "./types";

const PAGE_SIZE = 6;

export function productListOptions(filters: {
    category: ProductCategoryFilter;
    currency: Currency;
}) {
    return infiniteQueryOptions({
        queryKey: catalogKeys.list(filters),
        queryFn: async ({ pageParam }) => {
            const { data, error } = await api.products.get({
                query: {
                    limit: PAGE_SIZE,
                    currency: filters.currency,
                    ...(filters.category === undefined ? {} : { category: filters.category }),
                    ...(pageParam === undefined ? {} : { cursor: pageParam }),
                },
            });
            if (error) throw error;
            return data;
        },
        initialPageParam: undefined as string | undefined,
        getNextPageParam: (page) => page.nextCursor ?? undefined,
        retry: retryTransportErrors,
    });
}

export function productOptions(id: string, currency: Currency) {
    return queryOptions({
        queryKey: catalogKeys.detail(id, currency),
        queryFn: async () => {
            const { data, error } = await api.products({ id }).get({ query: { currency } });
            if (error) throw error;
            return data;
        },
        retry: retryTransportErrors,
    });
}
