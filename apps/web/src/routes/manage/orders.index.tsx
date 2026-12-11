import { useInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { describeApiError } from "@/api/error-utils";
import { orderListOptions } from "@/api/orders";
import type { OrderStatus, OrderSummary } from "@/api/types";
import { Alert } from "@/components/alert";
import { Badge } from "@/components/badge";
import { Button } from "@/components/button";
import { Input } from "@/components/input";
import { LoadingSwap } from "@/components/loading-spinner/LoadingSwap";
import { Panel } from "@/components/panel";
import { segmentClass, segmentedGroupClass } from "@/components/segmented";
import { LoadingState, StateMessage } from "@/components/state-message";
import { formatDateTime, formatMoney, orderReference } from "@/lib/format";
import { ORDER_STATUS, ORDER_STATUS_FILTERS, PAYMENT_STATUS, REFUND_STATUS } from "@/lib/status";

const isStatus = (value: unknown): value is OrderStatus =>
    ORDER_STATUS_FILTERS.includes(value as OrderStatus);
const SEARCH_DEBOUNCE_MS = 300;

type ListSearch = { status?: OrderStatus; q?: string };

export const Route = createFileRoute("/manage/orders/")({
    validateSearch: (search: Record<string, unknown>): ListSearch => ({
        ...(isStatus(search.status) ? { status: search.status } : {}),
        ...(typeof search.q === "string" && search.q.trim() !== "" ? { q: search.q } : {}),
    }),
    head: () => ({ meta: [{ title: "Orders · Order management" }] }),
    component: OrdersListRoute,
});

function OrdersListRoute() {
    const { status, q } = Route.useSearch();
    const navigate = useNavigate({ from: Route.fullPath });
    const [searchText, setSearchText] = useState(q ?? "");
    const orders = useInfiniteQuery(orderListOptions({ status, search: q }));
    const items = orders.data?.pages.flatMap((page) => page.items) ?? [];

    useEffect(() => {
        const timer = setTimeout(() => {
            const next = searchText.trim();
            if (next === (q ?? "")) return;
            void navigate({
                search: (previous) => ({ ...previous, q: next === "" ? undefined : next }),
                replace: true,
            });
        }, SEARCH_DEBOUNCE_MS);
        return () => clearTimeout(timer);
    }, [searchText, q, navigate]);

    const filtered = status !== undefined || q !== undefined;

    return (
        <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-1">
                <h1 className="text-2xl font-semibold tracking-tight text-zinc-950">Orders</h1>
                <p className="text-zinc-600">
                    Newest first. The list refreshes while payments or refunds are in progress.
                </p>
            </div>

            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                <div className="md:w-80">
                    <label htmlFor="order-search" className="sr-only">
                        Search orders
                    </label>
                    <Input
                        id="order-search"
                        type="search"
                        placeholder="Search by reference, order id, name or email"
                        className="h-9 bg-white"
                        value={searchText}
                        onChange={(event) => setSearchText(event.target.value)}
                    />
                </div>
                <nav
                    aria-label="Filter by status"
                    className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0"
                >
                    <div className={segmentedGroupClass}>
                        <Link
                            to="/manage/orders"
                            search={(previous) => ({ ...previous, status: undefined })}
                            aria-current={status === undefined ? "page" : undefined}
                            className={segmentClass(status === undefined)}
                        >
                            All
                        </Link>
                        {ORDER_STATUS_FILTERS.map((value) => (
                            <Link
                                key={value}
                                to="/manage/orders"
                                search={(previous) => ({ ...previous, status: value })}
                                aria-current={status === value ? "page" : undefined}
                                className={segmentClass(status === value)}
                            >
                                {ORDER_STATUS[value].label}
                            </Link>
                        ))}
                    </div>
                </nav>
            </div>

            {orders.isPending ? (
                <LoadingState label="Loading orders" />
            ) : orders.isError && items.length === 0 ? (
                <Alert
                    tone="danger"
                    title="We couldn't load orders"
                    action={
                        <Button variant="outline" onClick={() => orders.refetch()}>
                            Try again
                        </Button>
                    }
                >
                    {describeApiError(orders.error)}
                </Alert>
            ) : items.length === 0 ? (
                <StateMessage
                    title={filtered ? "No orders match" : "No orders yet"}
                    description={
                        filtered
                            ? "Try a different search or status."
                            : "Orders placed in the shop appear here."
                    }
                    action={
                        filtered ? (
                            <Link
                                to="/manage/orders"
                                onClick={() => setSearchText("")}
                                className="underline underline-offset-4"
                            >
                                Clear filters
                            </Link>
                        ) : (
                            <Link to="/" className="underline underline-offset-4">
                                Go to the shop
                            </Link>
                        )
                    }
                />
            ) : (
                <>
                    <Panel className="overflow-hidden">
                        <OrderTable orders={items} />
                        <OrderCards orders={items} />
                    </Panel>
                    <div className="flex flex-col items-center gap-2">
                        <p className="text-meta text-zinc-500" aria-live="polite">
                            Showing {items.length} {items.length === 1 ? "order" : "orders"}
                            {orders.hasNextPage ? "" : " · end of list"}
                        </p>
                        {orders.hasNextPage && (
                            <Button
                                variant="outline"
                                size="lg"
                                disabled={orders.isFetchingNextPage}
                                onClick={() => orders.fetchNextPage()}
                            >
                                <LoadingSwap loading={orders.isFetchingNextPage}>
                                    Load more orders
                                </LoadingSwap>
                            </Button>
                        )}
                        {orders.isFetchNextPageError && (
                            <p role="alert" className="text-meta text-red-700">
                                {describeApiError(orders.error)}
                            </p>
                        )}
                    </div>
                </>
            )}
        </div>
    );
}

function StatusBadges({ order }: { order: OrderSummary }) {
    const orderStatus = ORDER_STATUS[order.status];
    return (
        <div className="flex flex-wrap gap-1.5">
            <Badge tone={orderStatus.tone}>{orderStatus.label}</Badge>
            {order.refundStatus !== null && order.refundStatus !== "succeeded" && (
                <Badge tone={REFUND_STATUS[order.refundStatus].tone}>
                    {REFUND_STATUS[order.refundStatus].label}
                </Badge>
            )}
        </div>
    );
}

function OrderLink({ order }: { order: OrderSummary }) {
    return (
        <Link
            to="/manage/orders/$orderId"
            params={{ orderId: order.id }}
            className="nav-focus-ring rounded font-mono font-semibold text-zinc-950 after:absolute after:inset-0"
            aria-label={`Order ${orderReference(order.id)}, ${order.customer.name}`}
        >
            {orderReference(order.id)}
        </Link>
    );
}

function OrderTable({ orders }: { orders: OrderSummary[] }) {
    return (
        <table className="w-full text-left max-md:hidden">
            <thead className="border-b border-zinc-100 text-caption tracking-wide text-zinc-500 uppercase">
                <tr>
                    <th scope="col" className="px-5 py-3 font-medium">
                        Order
                    </th>
                    <th scope="col" className="px-3 py-3 font-medium">
                        Customer
                    </th>
                    <th scope="col" className="px-3 py-3 font-medium">
                        Status
                    </th>
                    <th scope="col" className="px-3 py-3 font-medium">
                        Payment
                    </th>
                    <th scope="col" className="px-5 py-3 text-right font-medium">
                        Total
                    </th>
                </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
                {orders.map((order) => (
                    <tr key={order.id} className="relative transition-colors hover:bg-zinc-50">
                        <td className="px-5 py-3 align-top">
                            <OrderLink order={order} />
                            <div className="text-meta text-zinc-500 tabular-nums">
                                {formatDateTime(order.createdAt)}
                            </div>
                        </td>
                        <td className="px-3 py-3 align-top">
                            <div className="font-medium text-zinc-900">{order.customer.name}</div>
                            <div className="text-meta text-zinc-500">{order.customer.email}</div>
                        </td>
                        <td className="px-3 py-3 align-top">
                            <StatusBadges order={order} />
                        </td>
                        <td className="px-3 py-3 align-top">
                            <Badge tone={PAYMENT_STATUS[order.paymentStatus].tone}>
                                {PAYMENT_STATUS[order.paymentStatus].label}
                            </Badge>
                        </td>
                        <td className="px-5 py-3 text-right align-top font-medium text-zinc-950 tabular-nums">
                            {formatMoney(order.totalMinor, order.currency)}
                        </td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

function OrderCards({ orders }: { orders: OrderSummary[] }) {
    return (
        <ul role="list" className="divide-y divide-zinc-100 md:hidden">
            {orders.map((order) => (
                <li key={order.id} className="relative flex flex-col gap-2 px-4 py-3">
                    <div className="flex items-baseline justify-between gap-3">
                        <OrderLink order={order} />
                        <span className="font-medium text-zinc-950 tabular-nums">
                            {formatMoney(order.totalMinor, order.currency)}
                        </span>
                    </div>
                    <div className="flex flex-col">
                        <span className="font-medium text-zinc-900">{order.customer.name}</span>
                        <span className="text-meta text-zinc-500">{order.customer.email}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                        <StatusBadges order={order} />
                        <span className="text-meta text-zinc-500 tabular-nums">
                            {formatDateTime(order.createdAt)}
                        </span>
                    </div>
                </li>
            ))}
        </ul>
    );
}
