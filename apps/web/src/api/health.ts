import { queryOptions } from "@tanstack/react-query";
import { api } from "./client";
import { healthKeys } from "./keys";

export function healthOptions() {
    return queryOptions({
        queryKey: healthKeys.status,
        queryFn: async () => {
            const { data, error } = await api.health.get();

            if (error) {
                throw error;
            }

            return data;
        },
    });
}
