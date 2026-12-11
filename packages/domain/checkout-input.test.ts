import { describe, expect, it } from "vitest";
import { consolidateItems, hasInsufficientStock, normalizeCouponCodes } from "./checkout-input";
import { parseCouponCode } from "./coupon";

const item = (productId: string, quantity: number) => ({ productId, quantity });
const many = (count: number, quantity = 1) =>
    Array.from({ length: count }, (_, index) => item(`p-${String(index).padStart(3, "0")}`, quantity));

describe("order item consolidation", () => {
    it("merges repeated products and orders lines by product id", () => {
        expect(consolidateItems([item("b", 2), item("a", 1), item("b", 3)])).toEqual({
            ok: true,
            items: [item("a", 1), item("b", 5)],
        });
    });

    it.each([
        ["an empty order", [], "empty"],
        ["a zero quantity", [item("a", 0)], "invalid_quantity"],
        ["a negative quantity", [item("a", -1)], "invalid_quantity"],
        ["a fractional quantity", [item("a", 1.5)], "invalid_quantity"],
        ["a NaN quantity", [item("a", Number.NaN)], "invalid_quantity"],
        ["an unsafe quantity", [item("a", Number.MAX_SAFE_INTEGER + 1)], "invalid_quantity"],
        ["a blank product id", [item("  ", 1)], "blank_product_id"],
    ])("rejects %s", (_, items, issue) => {
        expect(consolidateItems(items)).toEqual({ ok: false, issue });
    });

    it("applies the per-product limit after consolidation", () => {
        expect(consolidateItems([item("a", 100)]).ok).toBe(true);
        expect(consolidateItems([item("a", 101)])).toEqual({ ok: false, issue: "too_many_units_of_product" });
        expect(consolidateItems([item("a", 60), item("a", 41)])).toEqual({
            ok: false,
            issue: "too_many_units_of_product",
        });
    });

    it("allows 50 distinct products and rejects 51", () => {
        expect(consolidateItems(many(50)).ok).toBe(true);
        expect(consolidateItems(many(51))).toEqual({ ok: false, issue: "too_many_products" });
    });

    it("allows 1000 units in total and rejects 1001", () => {
        expect(consolidateItems(many(10, 100)).ok).toBe(true);
        expect(consolidateItems([...many(10, 100), item("extra", 1)])).toEqual({ ok: false, issue: "too_many_units" });
        expect(consolidateItems(Array.from({ length: 1001 }, () => item("a", 1)))).toEqual({
            ok: false,
            issue: "too_many_units",
        });
    });
});

describe("coupon code normalization", () => {
    it("trims, upper-cases, de-duplicates and sorts ordinally", () => {
        expect(normalizeCouponCodes([" welcome10", "TECH20", "Welcome10 ", "furn15"])).toEqual({
            ok: true,
            codes: ["FURN15", "TECH20", "WELCOME10"],
        });
    });

    it("sorts by code unit, not locale", () => {
        expect(normalizeCouponCodes(["b", "a", "Z", "_"])).toEqual({ ok: true, codes: ["A", "B", "Z", "_"] });
    });

    it("accepts no codes", () => {
        expect(normalizeCouponCodes([])).toEqual({ ok: true, codes: [] });
    });

    it("counts distinct codes after normalization", () => {
        const five = ["A", "B", "C", "D", "E"];
        expect(normalizeCouponCodes([...five, "a", " e "]).ok).toBe(true);
        expect(normalizeCouponCodes([...five, "F"])).toEqual({ ok: false, issue: "too_many_codes" });
    });

    it("limits a code to 64 characters", () => {
        expect(normalizeCouponCodes(["x".repeat(64)]).ok).toBe(true);
        expect(normalizeCouponCodes([` ${"x".repeat(64)} `]).ok).toBe(true);
        expect(normalizeCouponCodes(["x".repeat(65)])).toEqual({ ok: false, issue: "code_too_long" });
    });

    it.each(["", "   "])("rejects the blank code %j", (code) => {
        expect(normalizeCouponCodes([code])).toEqual({ ok: false, issue: "blank_code" });
    });

    it("accepts ASCII letters, digits, hyphens and underscores", () => {
        expect(normalizeCouponCodes(["spring-sale_2026", "\tA1\n"])).toEqual({
            ok: true,
            codes: ["A1", "SPRING-SALE_2026"],
        });
    });

    it.each([
        ["an inner space", "WEL COME"],
        ["punctuation", "a.b"],
        ["an accented letter", "café"],
        ["a sharp s that upper-cases to ASCII", "straße"],
        ["a ligature that upper-cases to ASCII", "\uFB00"],
        ["a dotless i that upper-cases to ASCII", "\u0131"],
        ["a long s that upper-cases to ASCII", "\u017Fale"],
        ["a Kelvin sign", "\u212A10"],
        ["a full-width letter", "\uFF37ELCOME"],
        ["an inner non-breaking space", "A\u00A0B"],
        ["a zero-width space", "A\u200BB"],
        ["an emoji", "SALE\u{1F389}"],
    ])("rejects a code with %s", (_, code) => {
        expect(normalizeCouponCodes([code])).toEqual({ ok: false, issue: "malformed_code" });
    });

    it("rejects the whole list when any code is malformed", () => {
        expect(normalizeCouponCodes(["WELCOME10", "straße"])).toEqual({ ok: false, issue: "malformed_code" });
    });
});

describe("parseCouponCode", () => {
    it("validates the trimmed original before upper-casing", () => {
        expect("ﬀ".toUpperCase()).toBe("FF");
        expect(parseCouponCode("ﬀ")).toEqual({ ok: false, issue: "malformed" });
        expect(parseCouponCode(" ff ")).toEqual({ ok: true, code: "FF" });
    });

    it("reports the most specific issue", () => {
        expect(parseCouponCode(" ")).toEqual({ ok: false, issue: "blank" });
        expect(parseCouponCode("é".repeat(65))).toEqual({ ok: false, issue: "malformed" });
        expect(parseCouponCode("x".repeat(65))).toEqual({ ok: false, issue: "too_long" });
    });
});

describe("stock", () => {
    it.each([
        [5, false, 5, false],
        [5, false, 6, true],
        [0, false, 1, true],
        [0, true, 1, false],
        [-2, true, 100, false],
    ])("in stock %d (oversell %s) for %d units is insufficient: %s", (inStock, allow, quantity, insufficient) => {
        expect(hasInsufficientStock({ inStock, allowSellingWhenOutOfStock: allow }, quantity)).toBe(insufficient);
    });
});
