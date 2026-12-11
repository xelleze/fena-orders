import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
    describeApiError,
    getApiErrorCode,
    getApiErrorStatus,
    isTransportError,
    retryTransportErrors,
    transportRetryDelay,
} from "@/api/error-utils";
import { orderKeys } from "@/api/keys";
import { orderOptions, payOrder } from "@/api/orders";
import type { OrderDetails } from "@/api/types";
import { Alert } from "@/components/alert";
import { Button, buttonVariants } from "@/components/button";
import { LoadingSwap } from "@/components/loading-spinner/LoadingSwap";
import { EmailStatus } from "@/components/orders/email-status";
import { OrderSnapshot } from "@/components/orders/order-snapshot";
import { PaymentAttempts } from "@/components/orders/payment-attempts";
import { PaymentDeadline } from "@/components/orders/payment-deadline";
import { Panel, PanelBody, PanelHeader } from "@/components/panel";
import { LoadingState, StateMessage } from "@/components/state-message";
import { useCart } from "@/lib/cart";
import { formatDateTime, formatMoney, formatTime, orderReference } from "@/lib/format";
import { clockOffset } from "@/lib/server-clock";
import { REFUND_STATUS } from "@/lib/status";
import { useIdempotencyKey } from "@/lib/use-idempotency-key";

export const Route = createFileRoute("/_store/orders/$orderId")({
    head: () => ({ meta: [{ title: "Your order · Fena Orders" }] }),
    component: OrderRoute,
});

function OrderRoute() {
    const { orderId } = Route.useParams();
    const order = useQuery(orderOptions(orderId));

    if (order.isPending) return <LoadingState label="Loading your order" />;

    if (order.isError) {
        const status = getApiErrorStatus(order.error);
        if (status === 404 || status === 422) {
            return (
                <StateMessage
                    title="Order not found"
                    description="Check the link, or start a new order from the shop."
                    action={
                        <Link to="/" className={buttonVariants({ variant: "outline" })}>
                            Go to the shop
                        </Link>
                    }
                />
            );
        }
        return (
            <Alert
                tone="danger"
                title="We couldn't load your order"
                action={
                    <Button variant="outline" onClick={() => order.refetch()}>
                        Try again
                    </Button>
                }
            >
                {describeApiError(order.error)}
            </Alert>
        );
    }

    const view = order.data;
    return (
        <div className="mx-auto flex max-w-3xl flex-col gap-6">
            {view.status === "pending_payment" && (
                <PendingPayment
                    order={view}
                    clockOffsetMs={clockOffset(view.serverTime, order.dataUpdatedAt)}
                    onDeadline={() => order.refetch()}
                />
            )}
            {view.status === "confirmed" && <Confirmed order={view} />}
            {view.status === "expired" && <Expired order={view} />}
            {view.status === "refunded" && <Refunded order={view} />}
        </div>
    );
}

function OrderHeading({
    order,
    title,
    lead,
}: {
    order: OrderDetails;
    title: string;
    lead: React.ReactNode;
}) {
    return (
        <div className="flex flex-col gap-2">
            <p className="text-meta text-zinc-500">
                Order{" "}
                <span className="font-mono font-medium text-zinc-700 select-text">
                    {orderReference(order.id)}
                </span>{" "}
                · placed {formatDateTime(order.createdAt)}
            </p>
            <h1 className="text-2xl font-semibold tracking-tight text-zinc-950">{title}</h1>
            <p className="text-zinc-600">{lead}</p>
        </div>
    );
}

function useReorder(order: OrderDetails) {
    const cart = useCart();
    const navigate = useNavigate();
    return async () => {
        cart.replace(order.lines.map(({ productId, quantity }) => ({ productId, quantity })));
        await navigate({ to: "/cart" });
    };
}

function PendingPayment({
    order,
    clockOffsetMs,
    onDeadline,
}: {
    order: OrderDetails;
    clockOffsetMs: number;
    onDeadline: () => void;
}) {
    const queryClient = useQueryClient();
    const idempotency = useIdempotencyKey();
    const reorder = useReorder(order);
    const total = formatMoney(order.totals.totalMinor, order.currency);

    const pay = useMutation({
        mutationFn: payOrder,
        retry: retryTransportErrors,
        retryDelay: transportRetryDelay,
        onSettled: async (_data, error) => {
            if (error === null || !isTransportError(error)) idempotency.settle();
            await queryClient.invalidateQueries({ queryKey: orderKeys.all });
        },
    });

    function attempt(simulate: "success" | "decline") {
        if (pay.isPending) return;
        pay.mutate({
            orderId: order.id,
            simulate,
            idempotencyKey: idempotency.keyFor(`${order.id}:${simulate}`),
        });
    }

    const latest = pay.data?.paymentAttempt;
    const errorCode = pay.isError ? getApiErrorCode(pay.error) : null;
    const cannotPay = errorCode === "INSUFFICIENT_STOCK" || errorCode === "COUPON_ALREADY_REDEEMED";

    return (
        <>
            <OrderHeading
                order={order}
                title="Complete your payment"
                lead={`Thanks, ${order.customer.name}. Your order is reserved at these prices until ${formatTime(order.expiresAt)}. Stock isn't held until you pay.`}
            />

            <Panel aria-label="Payment">
                <PanelBody className="flex flex-col gap-5 pt-5">
                    <PaymentDeadline
                        createdAt={order.createdAt}
                        expiresAt={order.expiresAt}
                        clockOffsetMs={clockOffsetMs}
                        onElapsed={onDeadline}
                    />

                    {latest?.status === "failed" && !pay.isPending && (
                        <Alert tone="danger" title="Payment declined">
                            The simulated provider declined the payment. Nothing was charged. You
                            can try again before the deadline.
                        </Alert>
                    )}
                    {latest?.status === "succeeded" && (
                        <Alert tone="success" title="Payment received">
                            Loading your confirmation…
                        </Alert>
                    )}
                    {pay.isError && (
                        <Alert
                            tone="danger"
                            title="Payment not taken"
                            action={
                                cannotPay ? (
                                    <Button variant="outline" onClick={reorder}>
                                        Start a new order with these items
                                    </Button>
                                ) : undefined
                            }
                        >
                            {describeApiError(pay.error)}
                            {errorCode === "INSUFFICIENT_STOCK" &&
                                " You can try again before the deadline if stock returns."}
                            {isTransportError(pay.error) &&
                                " Trying again is safe: the same payment won't be taken twice."}
                        </Alert>
                    )}

                    <div className="flex flex-col gap-3 rounded-tile border border-dashed border-zinc-300 p-4">
                        <div className="flex flex-col gap-0.5">
                            <h2 className="text-title font-semibold text-zinc-950">
                                Simulated payment
                            </h2>
                            <p className="text-meta text-zinc-500">
                                No real card is charged. Choose the outcome the payment provider
                                returns.
                            </p>
                        </div>
                        <div className="flex flex-col gap-2 sm:flex-row">
                            <Button
                                size="lg"
                                className="h-auto min-h-10 py-2 text-sm whitespace-normal sm:flex-1"
                                disabled={pay.isPending}
                                onClick={() => attempt("success")}
                            >
                                <LoadingSwap
                                    loading={pay.isPending && pay.variables.simulate === "success"}
                                >
                                    Simulate successful payment · {total}
                                </LoadingSwap>
                            </Button>
                            <Button
                                size="lg"
                                variant="outline"
                                className="h-10 text-sm"
                                disabled={pay.isPending}
                                onClick={() => attempt("decline")}
                            >
                                <LoadingSwap
                                    loading={pay.isPending && pay.variables.simulate === "decline"}
                                >
                                    Simulate declined payment
                                </LoadingSwap>
                            </Button>
                        </div>
                    </div>

                    {order.paymentAttempts.length > 0 && (
                        <div className="flex flex-col gap-2">
                            <h2 className="text-meta font-semibold text-zinc-700">
                                Payment attempts
                            </h2>
                            <PaymentAttempts attempts={order.paymentAttempts} />
                        </div>
                    )}
                </PanelBody>
            </Panel>

            <OrderSnapshot order={order} />
        </>
    );
}

function Confirmed({ order }: { order: OrderDetails }) {
    const email = order.notifications.find((item) => item.type === "order_confirmation");
    const refundStatus = order.refund.status;

    return (
        <>
            <OrderHeading
                order={order}
                title="Order confirmed"
                lead={
                    <>
                        Thank you, {order.customer.name}. We’ve received your payment of{" "}
                        <strong className="font-semibold text-zinc-950">
                            {formatMoney(order.totals.totalMinor, order.currency)}
                        </strong>
                        {order.paidAt && ` on ${formatDateTime(order.paidAt)}`}.
                    </>
                }
            />
            {refundStatus !== null && refundStatus !== "succeeded" && (
                <Alert
                    tone={refundStatus === "failed" ? "warning" : "info"}
                    title={REFUND_STATUS[refundStatus].label}
                >
                    {refundStatus === "failed"
                        ? "Your refund hasn't completed yet. Our team will retry it."
                        : "Your full refund is being processed. We'll email you when it completes."}
                </Alert>
            )}
            {email && (
                <Panel aria-label="Confirmation email">
                    <PanelBody className="pt-5">
                        <EmailStatus notification={email} />
                    </PanelBody>
                </Panel>
            )}
            <OrderSnapshot order={order} />
            <ClosingLinks orderId={order.id} />
        </>
    );
}

function Refunded({ order }: { order: OrderDetails }) {
    const email = order.notifications.find((item) => item.type === "refund_confirmation");
    const refund = order.refund.completed;

    return (
        <>
            <OrderHeading
                order={order}
                title="Order refunded"
                lead={
                    refund
                        ? `We refunded ${formatMoney(refund.amountMinor, refund.currency)} in full on ${formatDateTime(refund.completedAt)}.`
                        : "This order has been refunded in full."
                }
            />
            {email && (
                <Panel aria-label="Refund email">
                    <PanelBody className="pt-5">
                        <EmailStatus notification={email} />
                    </PanelBody>
                </Panel>
            )}
            <OrderSnapshot order={order} />
            <ClosingLinks orderId={order.id} />
        </>
    );
}

function Expired({ order }: { order: OrderDetails }) {
    const reorder = useReorder(order);
    return (
        <>
            <OrderHeading
                order={order}
                title="This order has expired"
                lead={`The payment deadline passed at ${formatTime(order.expiresAt)}. Nothing was charged, and no stock or coupons were used.`}
            />
            <Panel>
                <PanelHeader
                    title="Still want these items?"
                    description="Start a new order with the same items. Prices, stock and coupons are checked again."
                />
                <PanelBody className="flex flex-wrap gap-2">
                    <Button size="lg" onClick={reorder}>
                        Start a new order with these items
                    </Button>
                    <Link to="/" className={buttonVariants({ size: "lg", variant: "outline" })}>
                        Back to the shop
                    </Link>
                </PanelBody>
            </Panel>
            {order.paymentAttempts.length > 0 && (
                <Panel>
                    <PanelHeader title="Payment attempts" />
                    <PanelBody>
                        <PaymentAttempts attempts={order.paymentAttempts} />
                    </PanelBody>
                </Panel>
            )}
            <OrderSnapshot order={order} title="Expired order" />
        </>
    );
}

function ClosingLinks({ orderId }: { orderId: string }) {
    return (
        <div className="flex flex-wrap gap-2">
            <Link to="/" className={buttonVariants({ size: "lg" })}>
                Continue shopping
            </Link>
            <Link
                to="/manage/orders/$orderId"
                params={{ orderId }}
                className={buttonVariants({ size: "lg", variant: "outline" })}
            >
                View in order management
            </Link>
        </div>
    );
}
