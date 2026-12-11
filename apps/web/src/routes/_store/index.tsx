import { useInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { productListOptions } from "@/api/catalog";
import { describeApiError } from "@/api/error-utils";
import { Alert } from "@/components/alert";
import { Button } from "@/components/button";
import { ProductCard } from "@/components/catalog/product-card";
import { SegmentedButtons, segmentClass, segmentedGroupClass } from "@/components/segmented";
import { LoadingState, StateMessage } from "@/components/state-message";
import { LoadingSwap } from "@/components/loading-spinner/LoadingSwap";
import { useCart } from "@/lib/cart";
import { CURRENCY_LABELS } from "@/lib/format";

const CATEGORY_FILTERS = ["furniture", "electronics", "uncategorized"] as const;
type CategoryFilter = (typeof CATEGORY_FILTERS)[number];

const isCategory = (value: unknown): value is CategoryFilter =>
    CATEGORY_FILTERS.includes(value as CategoryFilter);

const CATEGORIES = [
    { value: undefined, label: "All" },
    { value: "furniture", label: "Furniture" },
    { value: "electronics", label: "Electronics" },
    { value: "uncategorized", label: "Other" },
] as const;

const CURRENCY_OPTIONS = [
    { value: "GBP", label: CURRENCY_LABELS.GBP },
    { value: "EUR", label: CURRENCY_LABELS.EUR },
] as const;

export const Route = createFileRoute("/_store/")({
    validateSearch: (search: Record<string, unknown>): { category?: CategoryFilter } =>
        isCategory(search.category) ? { category: search.category } : {},
    head: () => ({ meta: [{ title: "Shop · Fena Orders" }] }),
    component: CatalogueRoute,
});

function CatalogueRoute() {
    const { category } = Route.useSearch();
    const cart = useCart();
    const products = useInfiniteQuery(productListOptions({ category, currency: cart.currency }));
    const items = products.data?.pages.flatMap((page) => page.items) ?? [];

    return (
        <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-1">
                <h1 className="text-2xl font-semibold tracking-tight text-zinc-950">Shop</h1>
                <p className="max-w-2xl text-zinc-600">
                    Prices exclude VAT. Your final price, VAT and shipping are confirmed at checkout
                    in your account currency.
                </p>
            </div>

            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <nav aria-label="Categories" className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
                    <div className={segmentedGroupClass}>
                        {CATEGORIES.map((option) => (
                            <Link
                                key={option.label}
                                to="/"
                                search={{ category: option.value }}
                                aria-current={option.value === category ? "page" : undefined}
                                className={segmentClass(option.value === category)}
                            >
                                {option.label}
                            </Link>
                        ))}
                    </div>
                </nav>
                <div className="flex items-center gap-2">
                    <span className="text-meta text-zinc-500" aria-hidden="true">
                        Show prices in
                    </span>
                    <SegmentedButtons
                        label="Display currency"
                        value={cart.currency}
                        options={CURRENCY_OPTIONS}
                        onChange={cart.setCurrency}
                    />
                </div>
            </div>

            {products.isPending ? (
                <LoadingState label="Loading products" />
            ) : products.isError && items.length === 0 ? (
                <Alert
                    tone="danger"
                    title="We couldn't load the catalogue"
                    action={
                        <Button variant="outline" onClick={() => products.refetch()}>
                            Try again
                        </Button>
                    }
                >
                    {describeApiError(products.error)}
                </Alert>
            ) : items.length === 0 ? (
                <StateMessage
                    title="No products in this category"
                    description="Try another category to see more products."
                    action={
                        <Link to="/" search={{ category: undefined }} className="underline">
                            Show all products
                        </Link>
                    }
                />
            ) : (
                <>
                    <ul role="list" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                        {items.map((product) => (
                            <li key={product.id} className="grid">
                                <ProductCard product={product} />
                            </li>
                        ))}
                    </ul>
                    <div className="flex flex-col items-center gap-2 pt-2">
                        <p className="text-meta text-zinc-500" aria-live="polite">
                            Showing {items.length} {items.length === 1 ? "product" : "products"}
                            {products.hasNextPage ? "" : " · that's everything"}
                        </p>
                        {products.hasNextPage && (
                            <Button
                                variant="outline"
                                size="lg"
                                disabled={products.isFetchingNextPage}
                                onClick={() => products.fetchNextPage()}
                            >
                                <LoadingSwap loading={products.isFetchingNextPage}>
                                    Load more products
                                </LoadingSwap>
                            </Button>
                        )}
                        {products.isFetchNextPageError && (
                            <p role="alert" className="text-meta text-red-700">
                                {describeApiError(products.error)}
                            </p>
                        )}
                    </div>
                </>
            )}
        </div>
    );
}
