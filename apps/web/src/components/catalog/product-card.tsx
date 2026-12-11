import type { Product } from "@/api/types";
import { availabilityOf } from "@/lib/availability";
import { useCart } from "@/lib/cart";
import { formatMoney } from "@/lib/format";
import { Badge } from "../badge";
import { Button } from "../button";
import { toast } from "../toast";

const CATEGORY_LABELS = { furniture: "Furniture", electronics: "Electronics" } as const;

export function ProductCard({ product }: { product: Product }) {
    const cart = useCart();
    const availability = availabilityOf(product);
    const inCart = cart.quantityOf(product.id);
    const atLimit = availability.maxQuantity !== null && inCart >= availability.maxQuantity;
    const price = product.displayPrice;
    const headingId = `product-${product.id}`;

    function addToCart() {
        cart.add(product.id);
        toast.add({
            title: "Added to cart",
            description: product.name,
            type: "success",
            timeout: 2000,
        });
    }

    return (
        <article
            aria-labelledby={headingId}
            className="flex flex-col gap-4 rounded-card bg-white p-5 shadow-card"
        >
            <div className="flex items-center justify-between gap-2">
                <span className="text-caption font-medium tracking-wide text-zinc-500 uppercase">
                    {product.category === null ? "General" : CATEGORY_LABELS[product.category]}
                </span>
                <Badge tone={availability.tone}>{availability.label}</Badge>
            </div>
            <div className="flex flex-1 flex-col gap-1">
                <h2 id={headingId} className="text-base font-semibold tracking-tight text-zinc-950">
                    {product.name}
                </h2>
                <p className="text-zinc-600">{product.shortDescription}</p>
                {availability.detail && (
                    <p className="text-meta text-zinc-500">{availability.detail}</p>
                )}
            </div>
            <div className="flex items-end justify-between gap-3 border-t border-zinc-100 pt-4">
                <div className="flex min-w-0 flex-col">
                    {price.status === "available" ? (
                        <>
                            <p className="text-lg font-semibold text-zinc-950 tabular-nums">
                                {formatMoney(price.unitPriceMinor, price.currency)}
                                <span className="ml-1.5 text-meta font-normal text-zinc-500">
                                    excl. VAT
                                </span>
                            </p>
                            {price.conversion && (
                                <p className="text-meta text-zinc-500 tabular-nums">
                                    Converted from{" "}
                                    {formatMoney(
                                        price.conversion.sourceUnitPriceMinor,
                                        price.conversion.sourceCurrency,
                                    )}
                                </p>
                            )}
                        </>
                    ) : (
                        <p className="text-zinc-500">No price available</p>
                    )}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                    <Button
                        size="lg"
                        variant={inCart > 0 ? "outline" : "default"}
                        disabled={!availability.purchasable || atLimit}
                        onClick={addToCart}
                        aria-label={
                            inCart > 0
                                ? `Add another ${product.name}`
                                : `Add ${product.name} to cart`
                        }
                    >
                        {inCart > 0 ? "Add another" : "Add to cart"}
                    </Button>
                    {inCart > 0 && (
                        <span className="text-meta text-zinc-500 tabular-nums">
                            {atLimit ? `All ${inCart} available in cart` : `${inCart} in cart`}
                        </span>
                    )}
                </div>
            </div>
        </article>
    );
}
