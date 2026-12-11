import { type CatalogDependencies, getProduct, listProducts } from "@orders/application/catalog";
import { MAX_PAGE_SIZE } from "@orders/application/pagination";
import { PRODUCT_CATEGORY_FILTERS } from "@orders/domain/product";
import { CURRENCIES } from "@orders/domain/reference";
import { InvalidInputError, Result } from "@orders/errors";
import { type } from "arktype";
import { Elysia } from "elysia";
import { database } from "../utils/database";
import { errorResponse } from "../utils/errors";
import { exchangeRates } from "../utils/exchange-rates";
import { logger } from "../utils/logger";

const catalog: CatalogDependencies = {
    db: database.db,
    exchangeRates,
    logger: logger.child({ component: "catalog" }),
};

const DisplayCurrency = type.enumerated(...CURRENCIES);

const ProductListQuery = type({
    "category?": type.enumerated(...PRODUCT_CATEGORY_FILTERS),
    "limit?": type("string.integer.parse | number.integer").to(`1 <= number <= ${MAX_PAGE_SIZE}`),
    "cursor?": "string",
    "currency?": DisplayCurrency,
    "+": "reject",
});

const ProductParams = type({ id: "string" });
const ProductQuery = type({ "currency?": DisplayCurrency });

// Elysia leaves an encoded "/" in path params but decodes "%25", so `params.id` is ambiguous for
// supplied ids containing "/" or "%2F". The raw single path segment decodes unambiguously.
function productIdFrom(request: Request) {
    const { pathname } = new URL(request.url);
    try {
        return Result.ok(decodeURIComponent(pathname.slice(pathname.lastIndexOf("/") + 1)));
    } catch {
        return Result.err(new InvalidInputError("The product id is not correctly URL-encoded."));
    }
}

export const productsRouter = new Elysia({ prefix: "/products" })
    .get("/", { query: ProductListQuery }, async function listProductsRoute({ query }) {
        const result = await listProducts(catalog, query);
        if (!result.ok) return errorResponse(result.error);
        return result.value;
    })
    .get(
        "/:id",
        { params: ProductParams, query: ProductQuery },
        async function getProductRoute({ request, query }) {
            const id = productIdFrom(request);
            if (!id.ok) return errorResponse(id.error);
            const result = await getProduct(catalog, id.value, query.currency);
            if (!result.ok) return errorResponse(result.error);
            return result.value;
        },
    );
