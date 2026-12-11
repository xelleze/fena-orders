import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { type CheckoutRequest, checkoutPreviewOptions } from "@/api/checkout";
import {
    describeApiError,
    getApiErrorCode,
    isTransportError,
    retryTransportErrors,
    transportRetryDelay,
} from "@/api/error-utils";
import { checkoutKeys } from "@/api/keys";
import { createOrder } from "@/api/orders";
import type { CheckoutPreview, Currency } from "@/api/types";
import { Alert } from "@/components/alert";
import { Button, buttonVariants } from "@/components/button";
import { CouponStep } from "@/components/checkout/coupon-step";
import { CustomerStep, type IdentifiedCustomer } from "@/components/checkout/customer-step";
import { LoadingSwap } from "@/components/loading-spinner/LoadingSwap";
import { fromPreviewLine, LineItems, TotalsTable } from "@/components/orders/price-breakdown";
import { Panel, PanelBody, PanelHeader } from "@/components/panel";
import { LoadingState, StateMessage } from "@/components/state-message";
import { useCart } from "@/lib/cart";
import { COUNTRY_NAMES, formatMoney } from "@/lib/format";
import { useIdempotencyKey } from "@/lib/use-idempotency-key";

export const Route = createFileRoute("/_store/checkout")({
    head: () => ({ meta: [{ title: "Checkout · Fena Orders" }] }),
    component: CheckoutRoute,
});

const CART_PROBLEM_CODES = new Set([
    "PRODUCT_NOT_FOUND",
    "INSUFFICIENT_STOCK",
    "PRICE_UNAVAILABLE",
    "ORDER_LIMIT_EXCEEDED",
]);

type Reconfirmation = { previousTotalMinor: number; currency: Currency };

function CheckoutRoute() {
    const cart = useCart();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const [customer, setCustomer] = useState<IdentifiedCustomer | null>(null);
    const [couponCodes, setCouponCodes] = useState<string[]>([]);
    const [reconfirmation, setReconfirmation] = useState<Reconfirmation | null>(null);
    const idempotency = useIdempotencyKey();

    const request: CheckoutRequest | null =
        customer === null
            ? null
            : {
                  email: customer.email,
                  items: cart.lines.map(({ productId, quantity }) => ({ productId, quantity })),
                  couponCodes,
              };

    const preview = useQuery({
        ...checkoutPreviewOptions(request ?? { email: "", items: [], couponCodes: [] }),
        enabled: request !== null && request.items.length > 0,
    });

    const placeOrder = useMutation({
        mutationFn: createOrder,
        retry: retryTransportErrors,
        retryDelay: transportRetryDelay,
        onSuccess: async (order) => {
            idempotency.settle();
            await navigate({ to: "/orders/$orderId", params: { orderId: order.id } });
            cart.clear();
        },
        onError: async (error) => {
            if (!isTransportError(error)) idempotency.settle();
            if (getApiErrorCode(error) === "CHECKOUT_CHANGED" && preview.data && request) {
                setReconfirmation({
                    previousTotalMinor: preview.data.totals.totalMinor,
                    currency: preview.data.currency,
                });
                await queryClient.invalidateQueries({ queryKey: checkoutKeys.preview(request) });
            }
        },
    });

    if (cart.lines.length === 0 && !placeOrder.isPending && !placeOrder.isSuccess) {
        return (
            <div className="mx-auto max-w-2xl">
                <StateMessage
                    title="Your cart is empty"
                    description="Add products to your cart before checking out."
                    action={
                        <Link to="/" className={buttonVariants({ size: "lg" })}>
                            Browse products
                        </Link>
                    }
                />
            </div>
        );
    }

    function changeCoupons(next: string[]) {
        setReconfirmation(null);
        placeOrder.reset();
        setCouponCodes(next);
    }

    function submit() {
        if (placeOrder.isPending || request === null || !preview.data) return;
        const body = { ...request, fingerprint: preview.data.fingerprint };
        setReconfirmation(null);
        placeOrder.mutate({
            request: body,
            idempotencyKey: idempotency.keyFor(JSON.stringify(body)),
        });
    }

    const previewReady =
        preview.data !== undefined && !preview.isFetching && !preview.isPlaceholderData;

    return (
        <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-1">
                <Link
                    to="/cart"
                    className="w-fit text-meta text-zinc-600 underline-offset-4 hover:underline"
                >
                    ← Back to cart
                </Link>
                <h1 className="text-2xl font-semibold tracking-tight text-zinc-950">Checkout</h1>
            </div>
            <div className="grid gap-6 lg:grid-cols-[1fr_24rem] lg:items-start">
                <div className="flex flex-col gap-4">
                    <CustomerStep
                        customer={customer}
                        onIdentified={(identified) => {
                            placeOrder.reset();
                            setCustomer(identified);
                        }}
                        onChange={() => {
                            placeOrder.reset();
                            setReconfirmation(null);
                            setCustomer(null);
                        }}
                    />
                    <CouponStep
                        codes={couponCodes}
                        preview={preview.data}
                        disabled={customer === null}
                        onAdd={(code) => changeCoupons([...couponCodes, code])}
                        onRemove={(code) =>
                            changeCoupons(couponCodes.filter((existing) => existing !== code))
                        }
                    />
                </div>

                <Panel aria-label="Order summary" className="lg:sticky lg:top-20">
                    <PanelHeader
                        title="Order summary"
                        description={
                            preview.data
                                ? `Priced in ${preview.data.currency} for delivery to ${COUNTRY_NAMES[preview.data.deliveryCountry]}`
                                : undefined
                        }
                    />
                    <PanelBody className="flex flex-col gap-4">
                        {customer === null ? (
                            <p className="rounded-tile bg-zinc-50 px-4 py-6 text-center text-zinc-600">
                                Enter your email to see your final price, including discounts,
                                shipping and VAT.
                            </p>
                        ) : preview.isPending ? (
                            <LoadingState label="Calculating your total" className="py-10" />
                        ) : preview.isError ? (
                            <PreviewError error={preview.error} onRetry={() => preview.refetch()} />
                        ) : (
                            <PreviewSummary
                                preview={preview.data}
                                browsingCurrency={cart.currency}
                                updating={preview.isFetching}
                            />
                        )}

                        {reconfirmation && preview.data && (
                            <Alert tone="warning" title="Please review your updated total">
                                {reconfirmation.previousTotalMinor ===
                                preview.data.totals.totalMinor
                                    ? "Your order details changed since you reviewed them."
                                    : `Your total changed from ${formatMoney(reconfirmation.previousTotalMinor, reconfirmation.currency)} to ${formatMoney(preview.data.totals.totalMinor, preview.data.currency)}.`}{" "}
                                Nothing has been ordered yet. Place the order again to confirm.
                            </Alert>
                        )}

                        {placeOrder.isError &&
                            getApiErrorCode(placeOrder.error) !== "CHECKOUT_CHANGED" && (
                                <Alert tone="danger" title="We couldn't place your order">
                                    {describeApiError(placeOrder.error)}
                                    {isTransportError(placeOrder.error) &&
                                        " Trying again is safe: you won't be charged or get a second order."}
                                </Alert>
                            )}

                        {customer !== null && preview.data && !preview.isError && (
                            <div className="flex flex-col gap-2">
                                <Button
                                    size="lg"
                                    className="h-10 w-full text-sm"
                                    disabled={!previewReady || placeOrder.isPending}
                                    onClick={submit}
                                >
                                    <LoadingSwap loading={placeOrder.isPending}>
                                        {reconfirmation ? "Confirm and place order" : "Place order"}{" "}
                                        ·{" "}
                                        {formatMoney(
                                            preview.data.totals.totalMinor,
                                            preview.data.currency,
                                        )}
                                    </LoadingSwap>
                                </Button>
                                <p className="text-center text-meta text-zinc-500">
                                    You’ll have 10 minutes to pay after placing your order. Stock
                                    isn’t reserved until payment.
                                </p>
                            </div>
                        )}
                    </PanelBody>
                </Panel>
            </div>
        </div>
    );
}

function PreviewSummary({
    preview,
    browsingCurrency,
    updating,
}: {
    preview: CheckoutPreview;
    browsingCurrency: Currency;
    updating: boolean;
}) {
    const remainingForFreeShipping =
        preview.shippingPolicy.freeShippingThresholdMinor - preview.totals.discountedSubtotalMinor;

    return (
        <div
            className="flex flex-col gap-4 transition-opacity aria-busy:opacity-60"
            aria-busy={updating}
        >
            {preview.currency !== browsingCurrency && (
                <Alert tone="info">
                    Your account pays in {preview.currency}, so your order is priced in{" "}
                    {preview.currency} rather than {browsingCurrency}.
                </Alert>
            )}
            <LineItems lines={preview.lines.map(fromPreviewLine)} currency={preview.currency} />
            <TotalsTable
                totals={preview.totals}
                currency={preview.currency}
                vatRateBps={preview.vatRateBps}
                className="border-t border-zinc-100 pt-4"
            />
            {preview.totals.shippingMinor > 0 && remainingForFreeShipping > 0 && (
                <p className="text-meta text-zinc-500">
                    Spend {formatMoney(remainingForFreeShipping, preview.currency)} more before VAT
                    for free shipping.
                </p>
            )}
        </div>
    );
}

function PreviewError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
    const code = getApiErrorCode(error);
    const cartProblem = code !== null && CART_PROBLEM_CODES.has(code);

    return (
        <Alert
            tone="danger"
            title="We can't price this order"
            action={
                cartProblem ? (
                    <Link to="/cart" className={buttonVariants({ variant: "outline" })}>
                        Review cart
                    </Link>
                ) : code === "COUPON_COMBINATION_REJECTED" ? undefined : (
                    <Button variant="outline" onClick={onRetry}>
                        Try again
                    </Button>
                )
            }
        >
            {describeApiError(error)}
        </Alert>
    );
}
