import { Result } from "@orders/errors";
import { inArray } from "drizzle-orm";
import type { DB } from "../index";
import { coupons, customers, products } from "../schema";
import { inTransaction } from "../transaction";
import type { SeedPlan, SeedProblem } from "./plan";

type Counts = { inserted: number; existing: number };
export type SeedSummary = { customers: Counts; products: Counts; coupons: Counts };

function counts(planned: number, inserted: number): Counts {
    return { inserted, existing: planned - inserted };
}

export function applySeed(db: DB, plan: SeedPlan) {
    return inTransaction(db, async (tx) => {
        const insertedCustomers =
            plan.customers.length === 0
                ? []
                : await tx
                      .insert(customers)
                      .values(plan.customers)
                      .onConflictDoNothing({ target: customers.id })
                      .returning({ id: customers.id });

        const insertedProducts =
            plan.products.length === 0
                ? []
                : await tx
                      .insert(products)
                      .values(plan.products)
                      .onConflictDoNothing({ target: products.id })
                      .returning({ id: products.id });

        if (plan.coupons.length === 0) {
            return Result.ok<SeedSummary>({
                customers: counts(plan.customers.length, insertedCustomers.length),
                products: counts(plan.products.length, insertedProducts.length),
                coupons: counts(0, 0),
            });
        }

        const insertedCoupons = await tx
            .insert(coupons)
            .values(plan.coupons)
            .onConflictDoNothing({ target: coupons.codeNormalized })
            .returning({ id: coupons.id });

        const stored = await tx
            .select()
            .from(coupons)
            .where(
                inArray(
                    coupons.codeNormalized,
                    plan.coupons.map((coupon) => coupon.code),
                ),
            );
        const storedByCode = new Map(stored.map((coupon) => [coupon.codeNormalized, coupon]));
        const conflicts: SeedProblem[] = plan.coupons.flatMap((coupon) => {
            const existing = storedByCode.get(coupon.code);
            const matches =
                existing !== undefined &&
                existing.discountRateBps === coupon.discountRateBps &&
                existing.category === coupon.category &&
                existing.expired === coupon.expired;
            return matches
                ? []
                : [
                      {
                          record: `coupon ${coupon.code}`,
                          message: "differs from the coupon already in the database",
                      },
                  ];
        });
        if (conflicts.length > 0) return Result.err(conflicts);

        return Result.ok<SeedSummary>({
            customers: counts(plan.customers.length, insertedCustomers.length),
            products: counts(plan.products.length, insertedProducts.length),
            coupons: counts(plan.coupons.length, insertedCoupons.length),
        });
    });
}
