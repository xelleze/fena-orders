import { useQueries } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { productOptions } from "@/api/catalog";
import { describeApiError, getApiErrorStatus } from "@/api/error-utils";
import type { Product } from "@/api/types";
import { Alert } from "@/components/alert";
import { Badge } from "@/components/badge";
import { Button, buttonVariants } from "@/components/button";
import { Panel } from "@/components/panel";
import { QuantityStepper } from "@/components/quantity-stepper";
import { StateMessage } from "@/components/state-message";
import { availabilityOf } from "@/lib/availability";
import { type CartLine, MAX_QUANTITY_PER_PRODUCT, useCart } from "@/lib/cart";
import { formatMoney } from "@/lib/format";
import { LoadingSpinner } from "@/components/loading-spinner/LoadingSpinner";

export const Route = createFileRoute("/_store/cart")({
    head: () => ({ meta: [{ title: "Cart · Fena Orders" }] }),
    component: CartRoute,
});

type LineState =
    | { kind: "loading" }
    | { kind: "missing" }
    | { kind: "error"; message: string }
    | { kind: "ready"; product: Product; problem: string | null };

function CartRoute() {
    const cart = useCart();
    const products = useQueries({
        queries: cart.lines.map((line) => productOptions(line.productId, cart.currency)),
    });

    if (cart.lines.length === 0) {
        return (
            <div className="mx-auto flex max-w-2xl flex-col gap-6">
                <h1 className="text-2xl font-semibold tracking-tight text-zinc-950">Your cart</h1>
                <StateMessage
                    title="Your cart is empty"
                    description="Browse the shop and add products to start an order."
                    action={
                        <Link to="/" className={buttonVariants({ size: "lg" })}>
                            Browse products
                        </Link>
                    }
                />
            </div>
        );
    }

    const lines = cart.lines.map((line, index): [CartLine, LineState] => {
        const query = products[index];
        if (query === undefined || query.isPending) return [line, { kind: "loading" }];
        if (query.isError) {
            return getApiErrorStatus(query.error) === 404
                ? [line, { kind: "missing" }]
                : [line, { kind: "error", message: describeApiError(query.error) }];
        }
        return [line, { kind: "ready", product: query.data, problem: problemOf(query.data, line) }];
    });

    const blocked = lines.some(([, state]) => state.kind !== "ready" || state.problem !== null);
    const estimate = lines.reduce(
        (sum, [line, state]) =>
            state.kind === "ready" && state.product.displayPrice.status === "available"
                ? sum + state.product.displayPrice.unitPriceMinor * line.quantity
                : sum,
        0,
    );

    return (
        <div className="grid gap-6 lg:grid-cols-[1fr_20rem] lg:items-start">
            <div className="flex flex-col gap-4">
                <div className="flex items-baseline justify-between gap-4">
                    <h1 className="text-2xl font-semibold tracking-tight text-zinc-950">
                        Your cart
                    </h1>
                    <Link
                        to="/"
                        className="text-meta text-zinc-600 underline-offset-4 hover:underline"
                    >
                        Continue shopping
                    </Link>
                </div>
                <Panel>
                    <ul role="list" className="divide-y divide-zinc-100">
                        {lines.map(([line, state]) => (
                            <CartLineRow key={line.productId} line={line} state={state} />
                        ))}
                    </ul>
                </Panel>
            </div>

            <Panel className="flex flex-col gap-4 p-5 lg:sticky lg:top-20">
                <h2 className="text-title font-semibold text-zinc-950">Summary</h2>
                <dl className="flex justify-between gap-4 tabular-nums">
                    <dt className="text-zinc-600">Items ({cart.itemCount}), excl. VAT</dt>
                    <dd className="font-medium text-zinc-950">
                        {formatMoney(estimate, cart.currency)}
                    </dd>
                </dl>
                <p className="text-meta text-zinc-500">
                    This is an estimate. Discounts, shipping and VAT for your delivery country are
                    calculated at checkout, in your account currency.
                </p>
                {blocked && (
                    <Alert tone="warning">
                        Some items can’t be ordered. Remove them or change their quantity to
                        continue.
                    </Alert>
                )}
                {blocked ? (
                    <Button size="lg" disabled className="w-full">
                        Go to checkout
                    </Button>
                ) : (
                    <Link
                        to="/checkout"
                        className={buttonVariants({ size: "lg", className: "w-full" })}
                    >
                        Go to checkout
                    </Link>
                )}
            </Panel>
        </div>
    );
}

function problemOf(product: Product, line: CartLine) {
    const availability = availabilityOf(product);
    if (!availability.purchasable) return availability.detail ?? `${availability.label}.`;
    if (availability.maxQuantity !== null && line.quantity > availability.maxQuantity) {
        return `Only ${availability.maxQuantity} available. Reduce the quantity to continue.`;
    }
    return null;
}

function CartLineRow({ line, state }: { line: CartLine; state: LineState }) {
    const cart = useCart();
    const remove = (
        <Button variant="ghost" size="sm" onClick={() => cart.remove(line.productId)}>
            Remove
        </Button>
    );

    if (state.kind === "loading") {
        return (
            <li className="flex items-center gap-3 px-5 py-4 text-zinc-500">
                <LoadingSpinner size={16} label="Loading item" />
                Loading item…
            </li>
        );
    }

    if (state.kind !== "ready") {
        return (
            <li className="flex items-center justify-between gap-3 px-5 py-4">
                <div className="flex flex-col gap-0.5">
                    <p className="font-medium text-zinc-900">
                        {state.kind === "missing"
                            ? "Product no longer available"
                            : "Item unavailable"}
                    </p>
                    <p className="text-meta text-red-700">
                        {state.kind === "missing"
                            ? "This product has been removed from the shop."
                            : state.message}
                    </p>
                </div>
                {remove}
            </li>
        );
    }

    const { product, problem } = state;
    const availability = availabilityOf(product);
    const price = product.displayPrice;
    const max = Math.min(
        MAX_QUANTITY_PER_PRODUCT,
        availability.maxQuantity ?? MAX_QUANTITY_PER_PRODUCT,
    );

    return (
        <li className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                    <p className="font-medium text-zinc-950">{product.name}</p>
                    <Badge tone={availability.tone}>{availability.label}</Badge>
                </div>
                <p className="text-meta text-zinc-500 tabular-nums">
                    {price.status === "available"
                        ? `${formatMoney(price.unitPriceMinor, price.currency)} each, excl. VAT`
                        : "No price available"}
                </p>
                {problem && <p className="text-meta font-medium text-red-700">{problem}</p>}
            </div>
            <div className="flex items-center justify-between gap-4 sm:justify-end">
                <QuantityStepper
                    label={product.name}
                    value={line.quantity}
                    max={Math.max(max, line.quantity)}
                    onChange={(quantity) => cart.setQuantity(line.productId, quantity)}
                />
                <p className="w-24 text-right font-medium text-zinc-950 tabular-nums">
                    {price.status === "available"
                        ? formatMoney(price.unitPriceMinor * line.quantity, price.currency)
                        : "—"}
                </p>
                {remove}
            </div>
        </li>
    );
}
