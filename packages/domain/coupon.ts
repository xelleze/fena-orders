export const MAX_COUPON_CODE_LENGTH = 64;

const COUPON_CODE_PATTERN = /^[A-Za-z0-9_-]+$/u;

export type CouponCodeIssue = "blank" | "malformed" | "too_long";

/**
 * The single coupon-code normalizer for seeding, checkout and later workflows. The trimmed input is
 * validated as ASCII before upper-casing, so Unicode case mappings (such as "ß" to "SS") can never
 * turn an invalid code into a valid one, and JavaScript and PostgreSQL agree on the result.
 */
export function parseCouponCode(
    raw: string,
): { ok: true; code: string } | { ok: false; issue: CouponCodeIssue } {
    const trimmed = raw.trim();
    if (trimmed === "") return { ok: false, issue: "blank" };
    if (!COUPON_CODE_PATTERN.test(trimmed)) return { ok: false, issue: "malformed" };
    if (trimmed.length > MAX_COUPON_CODE_LENGTH) return { ok: false, issue: "too_long" };
    return { ok: true, code: trimmed.toUpperCase() };
}
