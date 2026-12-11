import { Result } from "@orders/errors";
import type { ProductCategory } from "@orders/domain/reference";
import { and, asc, eq, gt, inArray, isNull, type SQL } from "drizzle-orm";
import { dbQuery } from "../errors";
import type { DB } from "../index";
import { products } from "../schema";

const productColumns = {
    id: products.id,
    name: products.name,
    shortDescription: products.shortDescription,
    category: products.category,
    inStock: products.inStock,
    allowSellingWhenOutOfStock: products.allowSellingWhenOutOfStock,
    priceGbpMinor: products.priceGbpMinor,
    priceEurMinor: products.priceEurMinor,
};

export type ProductRow = {
    id: string;
    name: string;
    shortDescription: string;
    category: ProductCategory | null;
    inStock: number;
    allowSellingWhenOutOfStock: boolean;
    priceGbpMinor: bigint | null;
    priceEurMinor: bigint | null;
};

export type ProductPageQuery = {
    /** `null` selects uncategorized products; omit it to select every category. */
    category?: ProductCategory | null | undefined;
    afterId?: string | undefined;
    limit: number;
};

function categoryCondition(category: ProductCategory | null | undefined): SQL | undefined {
    if (category === undefined) return undefined;
    return category === null ? isNull(products.category) : eq(products.category, category);
}

export function listProductPage(db: DB, query: ProductPageQuery) {
    return dbQuery<ProductRow[]>(
        db
            .select(productColumns)
            .from(products)
            .where(
                and(
                    categoryCondition(query.category),
                    query.afterId === undefined ? undefined : gt(products.id, query.afterId),
                ),
            )
            .orderBy(asc(products.id))
            .limit(query.limit),
    );
}

export async function findProduct(db: DB, id: string) {
    const result = await dbQuery<ProductRow[]>(
        db.select(productColumns).from(products).where(eq(products.id, id)).limit(1),
    );
    return result.ok ? Result.ok(result.value[0]) : result;
}

export function findProductsByIds(db: DB, ids: readonly string[]) {
    return dbQuery<ProductRow[]>(
        db
            .select(productColumns)
            .from(products)
            .where(inArray(products.id, [...ids]))
            .orderBy(asc(products.id)),
    );
}
