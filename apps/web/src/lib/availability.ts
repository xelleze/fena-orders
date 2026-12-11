import type { BadgeTone } from "@/components/badge";
import type { Product } from "@/api/types";

const LOW_STOCK_DISPLAY_THRESHOLD = 5;

type Availability = {
    purchasable: boolean;
    label: string;
    tone: BadgeTone;
    detail?: string;
    /** The most the cart may hold, or null when stock doesn't limit it. */
    maxQuantity: number | null;
};

export function availabilityOf(product: Product): Availability {
    if (product.displayPrice.status === "unavailable") {
        return product.displayPrice.reason === "no_price"
            ? {
                  purchasable: false,
                  label: "Not for sale",
                  tone: "neutral",
                  detail: "This product has no current price.",
                  maxQuantity: 0,
              }
            : {
                  purchasable: false,
                  label: "Price unavailable",
                  tone: "warning",
                  detail: `We can't show a ${product.displayPrice.currency} price right now. Try the other currency.`,
                  maxQuantity: 0,
              };
    }
    if (product.availableQuantity === 0) {
        return product.allowSellingWhenOutOfStock
            ? {
                  purchasable: true,
                  label: "Available to order",
                  tone: "info",
                  detail: "Out of stock. Ships when restocked.",
                  maxQuantity: null,
              }
            : { purchasable: false, label: "Out of stock", tone: "danger", maxQuantity: 0 };
    }
    const maxQuantity = product.allowSellingWhenOutOfStock ? null : product.availableQuantity;
    if (product.availableQuantity <= LOW_STOCK_DISPLAY_THRESHOLD) {
        return {
            purchasable: true,
            label: `Only ${product.availableQuantity} left`,
            tone: "warning",
            maxQuantity,
        };
    }
    return { purchasable: true, label: "In stock", tone: "success", maxQuantity };
}
