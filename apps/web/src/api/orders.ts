import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import type { CheckoutRequest } from "./checkout";
import { clockOffset } from "@/lib/server-clock";
import { api } from "./client";
import { retryTransportErrors } from "./error-utils";
import { orderKeys } from "./keys";
import type { OrderDetails, OrderStatus } from "./types";

const FAST_POLL_MS = 2000;
const SLOW_POLL_MS = 10_000;
const PENDING_PAYMENT_POLL_MS = 15_000;
const FAST_POLL_WINDOW_MS = 60_000;
const DEADLINE_GRACE_MS = 250;

function pollSince(startedAt: string, now: number) {
    return now - Date.parse(startedAt) < FAST_POLL_WINDOW_MS ? FAST_POLL_MS : SLOW_POLL_MS;
}

const ACTIVE = new Set(["pending", "processing"]);

/**
 * Polls quickly while the worker has just been given something to do, then backs off. A pending
 * order is read again just after its deadline, on the server's clock, so the expiry shows promptly.
 */
function orderPollInterval(order: OrderDetails | undefined, receivedAt: number): number | false {
    if (order === undefined) return false;
    const now = Date.now() + clockOffset(order.serverTime, receivedAt);
    const intervals: number[] = [];
    if (order.status === "pending_payment") {
        const untilDeadline = Date.parse(order.expiresAt) - now;
        intervals.push(
            untilDeadline > 0
                ? Math.min(PENDING_PAYMENT_POLL_MS, untilDeadline + DEADLINE_GRACE_MS)
                : FAST_POLL_MS,
        );
    }
    for (const request of order.refund.requests) {
        if (ACTIVE.has(request.status)) intervals.push(pollSince(request.requestedAt, now));
    }
    for (const notification of order.notifications) {
        if (ACTIVE.has(notification.status)) intervals.push(pollSince(notification.createdAt, now));
    }
    return intervals.length === 0 ? false : Math.min(...intervals);
}

export function orderOptions(id: string) {
    return queryOptions({
        queryKey: orderKeys.detail(id),
        queryFn: async () => {
            const { data, error } = await api.orders({ id }).get();
            if (error) throw error;
            return data;
        },
        staleTime: 0,
        retry: retryTransportErrors,
        refetchInterval: (query) => orderPollInterval(query.state.data, query.state.dataUpdatedAt),
    });
}

const LIST_PAGE_SIZE = 20;
const LIST_POLL_MS = 5000;

export function orderListOptions(filters: {
    status: OrderStatus | undefined;
    search: string | undefined;
}) {
    return infiniteQueryOptions({
        queryKey: orderKeys.list(filters),
        queryFn: async ({ pageParam }) => {
            const { data, error } = await api.orders.get({
                query: {
                    limit: LIST_PAGE_SIZE,
                    ...(filters.status === undefined ? {} : { status: filters.status }),
                    ...(filters.search === undefined ? {} : { search: filters.search }),
                    ...(pageParam === undefined ? {} : { cursor: pageParam }),
                },
            });
            if (error) throw error;
            return data;
        },
        initialPageParam: undefined as string | undefined,
        getNextPageParam: (page) => page.nextCursor ?? undefined,
        staleTime: 0,
        retry: retryTransportErrors,
        refetchInterval: (query) => {
            const items = query.state.data?.pages.flatMap((page) => page.items) ?? [];
            const active = items.some(
                (item) =>
                    item.status === "pending_payment" ||
                    (item.refundStatus !== null && ACTIVE.has(item.refundStatus)),
            );
            return active ? LIST_POLL_MS : false;
        },
    });
}

export async function createOrder(input: {
    request: CheckoutRequest & { fingerprint: string };
    idempotencyKey: string;
}) {
    const { data, error } = await api.orders.post(input.request, {
        headers: { "idempotency-key": input.idempotencyKey },
    });
    if (error) throw error;
    return data;
}

export async function payOrder(input: {
    orderId: string;
    simulate: "success" | "decline";
    idempotencyKey: string;
}) {
    const { data, error } = await api
        .orders({ id: input.orderId })
        .payments.post(
            { simulate: input.simulate },
            { headers: { "idempotency-key": input.idempotencyKey } },
        );
    if (error) throw error;
    return data;
}

export async function requestRefund(input: { orderId: string; idempotencyKey: string }) {
    const { data, error } = await api
        .orders({ id: input.orderId })
        .refunds.post({}, { headers: { "idempotency-key": input.idempotencyKey } });
    if (error) throw error;
    return data;
}

export async function retryRefund(input: { orderId: string; refundRequestId: string }) {
    const { data, error } = await api
        .orders({ id: input.orderId })
        .refunds({ refundRequestId: input.refundRequestId })
        .retry.post({});
    if (error) throw error;
    return data;
}

export async function retryNotification(input: { orderId: string; notificationId: string }) {
    const { data, error } = await api
        .orders({ id: input.orderId })
        .notifications({ notificationId: input.notificationId })
        .retry.post({});
    if (error) throw error;
    return data;
}
