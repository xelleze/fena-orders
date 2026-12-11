import { and, eq, inArray } from "drizzle-orm";
import { dbQuery } from "../errors";
import type { DB } from "../index";
import { couponRedemptions, coupons } from "../schema";

export function findCouponsByNormalizedCodes(db: DB, codes: readonly string[]) {
    return dbQuery(
        db
            .select({
                id: coupons.id,
                code: coupons.codeNormalized,
                category: coupons.category,
                discountRateBps: coupons.discountRateBps,
                expired: coupons.expired,
            })
            .from(coupons)
            .where(inArray(coupons.codeNormalized, [...codes])),
    );
}

export function findRedeemedCouponIds(db: DB, customerId: string, couponIds: readonly string[]) {
    return dbQuery(
        db
            .select({ couponId: couponRedemptions.couponId })
            .from(couponRedemptions)
            .where(
                and(
                    eq(couponRedemptions.customerId, customerId),
                    inArray(couponRedemptions.couponId, [...couponIds]),
                ),
            ),
    );
}
