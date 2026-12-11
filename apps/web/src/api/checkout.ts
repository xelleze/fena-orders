import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { api } from "./client";
import { retryTransportErrors } from "./error-utils";
import { checkoutKeys } from "./keys";

export type CheckoutRequest = {
    email: string;
    items: { productId: string; quantity: number }[];
    couponCodes: string[];
};

export async function identifyCustomer(email: string) {
    const { data, error } = await api.customers.identify.post({ email });
    if (error) throw error;
    return data;
}

export function checkoutPreviewOptions(request: CheckoutRequest) {
    return queryOptions({
        queryKey: checkoutKeys.preview(request),
        queryFn: async () => {
            const { data, error } = await api.checkout.preview.post(request);
            if (error) throw error;
            return data;
        },
        placeholderData: keepPreviousData,
        staleTime: 0,
        retry: retryTransportErrors,
    });
}
