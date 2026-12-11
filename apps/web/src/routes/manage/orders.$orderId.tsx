import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import {
    describeApiError,
    getApiErrorStatus,
    isTransportError,
    retryTransportErrors,
    transportRetryDelay,
} from "@/api/error-utils";
import { orderKeys } from "@/api/keys";
import { orderOptions, requestRefund, retryNotification, retryRefund } from "@/api/orders";
import type { Notification, OrderDetails } from "@/api/types";
import { Alert } from "@/components/alert";
import { Badge } from "@/components/badge";
import { Button, buttonVariants } from "@/components/button";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogTitle,
} from "@/components/dialog";
import { LoadingSwap } from "@/components/loading-spinner/LoadingSwap";
import { OrderSnapshot } from "@/components/orders/order-snapshot";
import { PaymentAttempts } from "@/components/orders/payment-attempts";
import { RefundProgress } from "@/components/orders/refund-progress";
import {
    DescriptionItem,
    DescriptionList,
    Panel,
    PanelBody,
    PanelHeader,
} from "@/components/panel";
import { LoadingState, StateMessage } from "@/components/state-message";
import { toast } from "@/components/toast";
import { formatDate, formatDateTime, formatMoney, orderReference } from "@/lib/format";
import {
    NOTIFICATION_STATUS,
    NOTIFICATION_TYPE,
    ORDER_STATUS,
    PAYMENT_STATUS,
    REFUND_STATUS,
} from "@/lib/status";
import { useIdempotencyKey } from "@/lib/use-idempotency-key";

export const Route = createFileRoute("/manage/orders/$orderId")({
    head: () => ({ meta: [{ title: "Order details · Order management" }] }),
    component: OrderDetailsRoute,
});

function OrderDetailsRoute() {
    const { orderId } = Route.useParams();
    const order = useQuery(orderOptions(orderId));

    const back = (
        <Link
            to="/manage/orders"
            className="w-fit text-meta text-zinc-600 underline-offset-4 hover:underline"
        >
            ← All orders
        </Link>
    );

    if (order.isPending) return <LoadingState label="Loading order" />;

    if (order.isError) {
        const status = getApiErrorStatus(order.error);
        return (
            <div className="flex flex-col gap-4">
                {back}
                {status === 404 || status === 422 ? (
                    <StateMessage title="Order not found" description="No order has this id." />
                ) : (
                    <Alert
                        tone="danger"
                        title="We couldn't load this order"
                        action={
                            <Button variant="outline" onClick={() => order.refetch()}>
                                Try again
                            </Button>
                        }
                    >
                        {describeApiError(order.error)}
                    </Alert>
                )}
            </div>
        );
    }

    const view = order.data;
    const orderStatus = ORDER_STATUS[view.status];
    const paymentStatus = PAYMENT_STATUS[view.paymentStatus];

    return (
        <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-2">
                {back}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <h1 className="text-2xl font-semibold tracking-tight text-zinc-950">
                        Order <span className="font-mono">{orderReference(view.id)}</span>
                    </h1>
                    <div className="flex flex-wrap gap-1.5" data-testid="order-status">
                        <Badge tone={orderStatus.tone}>{orderStatus.label}</Badge>
                        {paymentStatus.label !== orderStatus.label && (
                            <Badge tone={paymentStatus.tone}>{paymentStatus.label}</Badge>
                        )}
                        {view.refund.status !== null && view.refund.status !== "succeeded" && (
                            <Badge tone={REFUND_STATUS[view.refund.status].tone}>
                                {REFUND_STATUS[view.refund.status].label}
                            </Badge>
                        )}
                    </div>
                </div>
                <p className="font-mono text-meta text-zinc-500 select-text">{view.id}</p>
            </div>

            <div className="grid gap-6 lg:grid-cols-[1fr_20rem] lg:items-start">
                <aside className="flex flex-col gap-4 lg:sticky lg:top-8 lg:col-start-2 lg:row-start-1">
                    <ActionsPanel order={view} />
                    <CustomerPanel order={view} />
                </aside>
                <div className="flex flex-col gap-4 lg:col-start-1 lg:row-start-1">
                    <PaymentPanel order={view} />
                    <RefundPanel order={view} />
                    <NotificationsPanel order={view} />
                    <OrderSnapshot order={view} title="Financial snapshot" />
                </div>
            </div>
        </div>
    );
}

function useInvalidateOrders() {
    const queryClient = useQueryClient();
    return () => queryClient.invalidateQueries({ queryKey: orderKeys.all });
}

function noActionReason(order: OrderDetails) {
    switch (order.status) {
        case "expired":
            return "The order expired unpaid. Nothing was charged.";
        case "refunded":
            return "The order has been refunded in full.";
        case "pending_payment":
            return "Waiting for the customer to pay.";
        case "confirmed":
            if (order.refund.status === "pending" || order.refund.status === "processing") {
                return "A refund is in progress.";
            }
            if (order.refund.status === "failed") {
                return "The refund failed. Retry it from the refund section.";
            }
            return order.refund.refundableUntil
                ? `The 30-day refund window closed on ${formatDate(order.refund.refundableUntil)}.`
                : "No actions are available.";
    }
}

function ActionsPanel({ order }: { order: OrderDetails }) {
    const canRefund = order.availableActions.includes("refund");
    const canPay = order.availableActions.includes("pay");

    return (
        <Panel aria-label="Actions">
            <PanelHeader title="Actions" />
            <PanelBody className="flex flex-col gap-3">
                {canRefund && <RefundAction order={order} />}
                {canPay && (
                    <Link
                        to="/orders/$orderId"
                        params={{ orderId: order.id }}
                        className={buttonVariants({ variant: "outline", size: "lg" })}
                    >
                        Open the customer’s payment page
                    </Link>
                )}
                {!canRefund && <p className="text-meta text-zinc-600">{noActionReason(order)}</p>}
                {canRefund && order.refund.refundableUntil && (
                    <p className="text-meta text-zinc-500">
                        Refundable until {formatDateTime(order.refund.refundableUntil)}.
                    </p>
                )}
            </PanelBody>
        </Panel>
    );
}

function RefundAction({ order }: { order: OrderDetails }) {
    const [open, setOpen] = useState(false);
    const idempotency = useIdempotencyKey();
    const invalidate = useInvalidateOrders();
    const amount = formatMoney(order.totals.totalMinor, order.currency);

    const refund = useMutation({
        mutationFn: requestRefund,
        retry: retryTransportErrors,
        retryDelay: transportRetryDelay,
        onSuccess: () => {
            idempotency.settle();
            setOpen(false);
            toast.add({
                title: "Refund requested",
                description: "The worker is processing it. This page updates automatically.",
                type: "success",
            });
        },
        onError: (error) => {
            if (!isTransportError(error)) idempotency.settle();
        },
        onSettled: invalidate,
    });

    function confirm() {
        if (refund.isPending) return;
        refund.mutate({ orderId: order.id, idempotencyKey: idempotency.keyFor(order.id) });
    }

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (refund.isPending) return;
                if (next) refund.reset();
                setOpen(next);
            }}
        >
            <Button size="lg" variant="destructive" onClick={() => setOpen(true)}>
                Refund {amount}
            </Button>
            <DialogContent className="sm:max-w-md">
                <DialogTitle>Refund this order in full?</DialogTitle>
                <DialogDescription>
                    {order.customer.name} will be refunded {amount}, the whole original payment
                    including shipping and VAT. Stock and coupon redemptions are not restored, and
                    this can’t be undone.
                </DialogDescription>
                {refund.isError && (
                    <Alert tone="danger">
                        {describeApiError(refund.error)}
                        {isTransportError(refund.error) &&
                            " Trying again is safe: the order won't be refunded twice."}
                    </Alert>
                )}
                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                    <DialogClose
                        render={<Button variant="outline" size="lg" disabled={refund.isPending} />}
                    >
                        Cancel
                    </DialogClose>
                    <Button
                        size="lg"
                        variant="destructive"
                        disabled={refund.isPending}
                        onClick={confirm}
                    >
                        <LoadingSwap loading={refund.isPending}>
                            Confirm refund of {amount}
                        </LoadingSwap>
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}

function CustomerPanel({ order }: { order: OrderDetails }) {
    return (
        <Panel aria-label="Customer">
            <PanelHeader
                title="Customer"
                description="Statistics are live, not part of the snapshot."
            />
            <PanelBody className="flex flex-col gap-3">
                <div className="flex flex-col">
                    <span className="font-medium text-zinc-950">{order.customer.name}</span>
                    <span className="text-meta break-all text-zinc-600 select-text">
                        {order.customer.email}
                    </span>
                </div>
                <DescriptionList>
                    <DescriptionItem term="Completed orders">
                        {order.customer.completedOrdersCount}
                    </DescriptionItem>
                    <DescriptionItem term="Abandoned orders">
                        {order.customer.abandonedOrdersCount}
                    </DescriptionItem>
                </DescriptionList>
            </PanelBody>
        </Panel>
    );
}

function PaymentPanel({ order }: { order: OrderDetails }) {
    return (
        <Panel aria-label="Payment">
            <PanelHeader title="Payment" />
            <PanelBody className="flex flex-col gap-4">
                <DescriptionList>
                    <DescriptionItem term="Amount">
                        {formatMoney(order.totals.totalMinor, order.currency)}
                    </DescriptionItem>
                    <DescriptionItem term="Placed">
                        {formatDateTime(order.createdAt)}
                    </DescriptionItem>
                    <DescriptionItem term="Payment deadline">
                        {formatDateTime(order.expiresAt)}
                    </DescriptionItem>
                    {order.paidAt && (
                        <DescriptionItem term="Paid">
                            {formatDateTime(order.paidAt)}
                        </DescriptionItem>
                    )}
                    {order.expiredAt && (
                        <DescriptionItem term="Expired">
                            {formatDateTime(order.expiredAt)}
                        </DescriptionItem>
                    )}
                </DescriptionList>
                <div className="flex flex-col gap-2 border-t border-zinc-100 pt-4">
                    <h3 className="text-meta font-semibold text-zinc-700">Attempts</h3>
                    <PaymentAttempts attempts={order.paymentAttempts} />
                </div>
            </PanelBody>
        </Panel>
    );
}

function RefundPanel({ order }: { order: OrderDetails }) {
    const invalidate = useInvalidateOrders();
    const retry = useMutation({
        mutationFn: retryRefund,
        onSuccess: () => toast.add({ title: "Refund retry started", type: "success" }),
        onError: (error) =>
            toast.add({
                title: "Couldn't retry the refund",
                description: describeApiError(error),
                type: "error",
            }),
        onSettled: invalidate,
    });
    const { requests, completed } = order.refund;

    if (requests.length === 0) {
        return (
            <Panel aria-label="Refund">
                <PanelHeader title="Refund" />
                <PanelBody>
                    <p className="text-meta text-zinc-500">No refund has been requested.</p>
                </PanelBody>
            </Panel>
        );
    }

    return (
        <Panel aria-label="Refund">
            <PanelHeader
                title="Refund"
                description="Refunds are processed asynchronously by the worker."
            />
            <PanelBody className="flex flex-col gap-4">
                {order.refund.status !== null && <RefundProgress status={order.refund.status} />}
                {completed && (
                    <Alert
                        tone="info"
                        title={`Refunded ${formatMoney(completed.amountMinor, completed.currency)}`}
                    >
                        Completed {formatDateTime(completed.completedAt)}. Refund{" "}
                        <span className="font-mono select-text">{completed.id}</span>
                    </Alert>
                )}
                <ul role="list" className="flex flex-col gap-3">
                    {requests.map((request) => {
                        const status = REFUND_STATUS[request.status];
                        const canRetry = request.availableActions.includes("retry");
                        return (
                            <li
                                key={request.id}
                                className="flex flex-col gap-2 rounded-tile bg-zinc-50 px-4 py-3"
                            >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="font-medium text-zinc-900">
                                        Requested {formatDateTime(request.requestedAt)}
                                    </span>
                                    <Badge tone={status.tone}>{status.label}</Badge>
                                </div>
                                <p className="text-meta text-zinc-600 tabular-nums">
                                    Attempt {request.attemptCount} · cycle{" "}
                                    {request.executionGeneration}
                                    {request.failureCode && ` · last error: ${request.failureCode}`}
                                    {request.completedAt &&
                                        ` · finished ${formatDateTime(request.completedAt)}`}
                                </p>
                                {canRetry && (
                                    <Button
                                        variant="outline"
                                        className="w-fit"
                                        disabled={retry.isPending}
                                        onClick={() =>
                                            retry.mutate({
                                                orderId: order.id,
                                                refundRequestId: request.id,
                                            })
                                        }
                                    >
                                        <LoadingSwap loading={retry.isPending}>
                                            Retry refund
                                        </LoadingSwap>
                                    </Button>
                                )}
                            </li>
                        );
                    })}
                </ul>
            </PanelBody>
        </Panel>
    );
}

function NotificationsPanel({ order }: { order: OrderDetails }) {
    return (
        <Panel aria-label="Emails">
            <PanelHeader
                title="Emails"
                description="Delivered asynchronously. A failed email never changes the order."
            />
            <PanelBody>
                {order.notifications.length === 0 ? (
                    <p className="text-meta text-zinc-500">
                        No emails yet. A confirmation is sent after payment and after a refund.
                    </p>
                ) : (
                    <ul role="list" className="flex flex-col gap-3">
                        {order.notifications.map((notification) => (
                            <NotificationRow
                                key={notification.id}
                                orderId={order.id}
                                notification={notification}
                            />
                        ))}
                    </ul>
                )}
            </PanelBody>
        </Panel>
    );
}

function NotificationRow({
    orderId,
    notification,
}: {
    orderId: string;
    notification: Notification;
}) {
    const invalidate = useInvalidateOrders();
    const retry = useMutation({
        mutationFn: retryNotification,
        onSuccess: () => toast.add({ title: "Email resend started", type: "success" }),
        onError: (error) =>
            toast.add({
                title: "Couldn't resend the email",
                description: describeApiError(error),
                type: "error",
            }),
        onSettled: invalidate,
    });
    const status = NOTIFICATION_STATUS[notification.status];

    return (
        <li
            className="flex flex-col gap-2 rounded-tile bg-zinc-50 px-4 py-3"
            data-testid={`notification-${notification.type}`}
        >
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-zinc-900">
                    {NOTIFICATION_TYPE[notification.type]}
                </span>
                <Badge tone={status.tone}>{status.label}</Badge>
            </div>
            <p className="text-meta break-all text-zinc-600">To {notification.recipientEmail}</p>
            <p className="text-meta text-zinc-600 tabular-nums">
                Attempt {notification.attemptCount} · cycle {notification.executionGeneration}
                {notification.lastFailureCode && ` · last error: ${notification.lastFailureCode}`}
                {notification.sentAt && ` · sent ${formatDateTime(notification.sentAt)}`}
            </p>
            {notification.availableActions.includes("retry") && (
                <Button
                    variant="outline"
                    className="w-fit"
                    disabled={retry.isPending}
                    onClick={() => retry.mutate({ orderId, notificationId: notification.id })}
                >
                    <LoadingSwap loading={retry.isPending}>Resend email</LoadingSwap>
                </Button>
            )}
        </li>
    );
}
