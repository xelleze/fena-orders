import { type CheckoutDependencies, previewCheckout } from "@orders/application/checkout";
import { type } from "arktype";
import { Elysia } from "elysia";
import { database } from "../utils/database";
import { errorResponse } from "../utils/errors";
import { exchangeRates } from "../utils/exchange-rates";
import { logger } from "../utils/logger";

const checkout: CheckoutDependencies = {
    db: database.db,
    exchangeRates,
    logger: logger.child({ component: "checkout" }),
};

const CheckoutItem = type({ productId: "string", quantity: "number", "+": "reject" });

const CheckoutPreviewBody = type({
    email: "string",
    items: CheckoutItem.array(),
    "couponCodes?": "string[]",
    "+": "reject",
});

export const checkoutRouter = new Elysia({ prefix: "/checkout" }).post(
    "/preview",
    {
        body: CheckoutPreviewBody,
        transform({ set }) {
            set.headers["cache-control"] = "no-store";
        },
    },
    async function previewCheckoutRoute({ body }) {
        const result = await previewCheckout(checkout, body);
        if (!result.ok) return errorResponse(result.error);
        return result.value;
    },
);
