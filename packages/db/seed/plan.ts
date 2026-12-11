import {
    type CouponCodeIssue,
    MAX_COUPON_CODE_LENGTH,
    parseCouponCode,
} from "@orders/domain/coupon";
import { isValidEmail, normalizeEmail } from "@orders/domain/customer";
import {
    BASIS_POINTS_PER_WHOLE,
    type Currency,
    type DeliveryCountry,
    type ProductCategory,
} from "@orders/domain/reference";
import { Result, type ResultValue } from "@orders/errors";
import { type } from "arktype";

const INT4_MAX = 2_147_483_647;

const COUPON_CODE_PROBLEMS: Record<CouponCodeIssue, string> = {
    blank: "an empty code",
    malformed: "a code with characters other than A–Z, a–z, 0–9, hyphen and underscore",
    too_long: `a code longer than ${MAX_COUPON_CODE_LENGTH} characters`,
};

const Category = type("'furniture' | 'electronics' | null");

const SuppliedCoupon = type({
    code: "string",
    expired: "boolean",
    discountPercentage: "number",
    category: Category,
});

const SuppliedCustomer = type({
    id: "string",
    name: "string",
    email: "string",
    deliveryCountry: "'GB' | 'IE'",
    orderCurrency: "'GBP' | 'EUR'",
    completedOrdersCount: `0 <= number.integer <= ${INT4_MAX}`,
    abandonedOrdersCount: `0 <= number.integer <= ${INT4_MAX}`,
    discountCoupons: SuppliedCoupon.array(),
});

const SuppliedProduct = type({
    id: "string",
    name: "string",
    shortDescription: "string",
    inStock: `${-INT4_MAX} <= number.integer <= ${INT4_MAX}`,
    allowSellingWhenOutOfStock: "boolean",
    category: Category,
    priceList: {
        "gbpMinor?": `0 <= number.integer <= ${Number.MAX_SAFE_INTEGER}`,
        "eurMinor?": `0 <= number.integer <= ${Number.MAX_SAFE_INTEGER}`,
    },
});

export type SeedSource = { customers: unknown; products: unknown };

export type SeedProblem = { record: string; message: string };

type SeedCustomer = {
    id: string;
    name: string;
    email: string;
    deliveryCountry: DeliveryCountry;
    orderCurrency: Currency;
    completedOrdersCount: number;
    abandonedOrdersCount: number;
};

type SeedProduct = {
    id: string;
    name: string;
    shortDescription: string;
    category: ProductCategory | null;
    inStock: number;
    allowSellingWhenOutOfStock: boolean;
    priceGbpMinor: bigint | null;
    priceEurMinor: bigint | null;
};

type SeedCoupon = {
    code: string;
    discountRateBps: number;
    category: ProductCategory | null;
    expired: boolean;
};

export type SeedPlan = {
    customers: SeedCustomer[];
    products: SeedProduct[];
    coupons: SeedCoupon[];
};

type CouponOrigin = SeedCoupon & { customerId: string };

function toBasisPoints(percentage: number) {
    const basisPoints = Math.round((percentage * BASIS_POINTS_PER_WHOLE) / 100);
    const exact = Math.abs((basisPoints * 100) / BASIS_POINTS_PER_WHOLE - percentage) < 1e-9;
    return exact ? basisPoints : null;
}

function describeCoupon(coupon: SeedCoupon) {
    const category = coupon.category ?? "all categories";
    return `${coupon.discountRateBps} bps, ${category}, ${coupon.expired ? "expired" : "active"}`;
}

function sameCoupon(left: SeedCoupon, right: SeedCoupon) {
    return (
        left.discountRateBps === right.discountRateBps &&
        left.category === right.category &&
        left.expired === right.expired
    );
}

function planCustomers(input: unknown, problems: SeedProblem[]) {
    const rows = type("unknown[]")(input);
    if (rows instanceof type.errors) {
        problems.push({ record: "customers", message: "must be an array" });
        return { customers: [], coupons: [] };
    }

    const customers: SeedCustomer[] = [];
    const coupons: CouponOrigin[] = [];
    const ids = new Set<string>();
    const emails = new Map<string, string>();

    for (const [index, row] of rows.entries()) {
        const parsed = SuppliedCustomer(row);
        if (parsed instanceof type.errors) {
            problems.push({ record: `customers[${index}]`, message: parsed.summary });
            continue;
        }

        const id = parsed.id.trim();
        const record = `customer ${JSON.stringify(id)}`;
        const email = parsed.email.trim();
        const normalized = normalizeEmail(email);
        let valid = true;

        if (id === "" || id !== parsed.id) {
            problems.push({
                record: `customers[${index}]`,
                message: "id must be non-empty without surrounding whitespace",
            });
            valid = false;
        } else if (ids.has(id)) {
            problems.push({ record, message: "duplicate customer id" });
            valid = false;
        }
        if (parsed.name.trim() === "") {
            problems.push({ record, message: "name must not be empty" });
            valid = false;
        }
        const holder = emails.get(normalized);
        if (!isValidEmail(email)) {
            problems.push({ record, message: "email is not a valid address" });
            valid = false;
        } else if (holder !== undefined) {
            problems.push({
                record,
                message: `email collides with customer ${JSON.stringify(holder)}`,
            });
            valid = false;
        }

        for (const [couponIndex, coupon] of parsed.discountCoupons.entries()) {
            const parsedCode = parseCouponCode(coupon.code);
            const discountRateBps = toBasisPoints(coupon.discountPercentage);
            if (!parsedCode.ok) {
                problems.push({
                    record,
                    message: `discountCoupons[${couponIndex}] has ${COUPON_CODE_PROBLEMS[parsedCode.issue]}`,
                });
                valid = false;
                continue;
            }
            const { code } = parsedCode;
            if (
                discountRateBps === null ||
                discountRateBps <= 0 ||
                discountRateBps >= BASIS_POINTS_PER_WHOLE
            ) {
                problems.push({
                    record,
                    message: `coupon ${code} needs a percentage above 0, below 100 and with at most two decimals`,
                });
                valid = false;
            } else {
                coupons.push({
                    code,
                    discountRateBps,
                    category: coupon.category,
                    expired: coupon.expired,
                    customerId: id,
                });
            }
        }

        if (!valid) continue;
        ids.add(id);
        emails.set(normalized, id);
        customers.push({
            id,
            name: parsed.name,
            email,
            deliveryCountry: parsed.deliveryCountry,
            orderCurrency: parsed.orderCurrency,
            completedOrdersCount: parsed.completedOrdersCount,
            abandonedOrdersCount: parsed.abandonedOrdersCount,
        });
    }

    return { customers, coupons };
}

function planCoupons(origins: CouponOrigin[], problems: SeedProblem[]) {
    const byCode = new Map<string, CouponOrigin[]>();
    for (const origin of origins)
        byCode.set(origin.code, [...(byCode.get(origin.code) ?? []), origin]);

    const coupons: SeedCoupon[] = [];
    for (const [code, definitions] of byCode) {
        const [first, ...rest] = definitions;
        if (!first) continue;
        if (rest.every((definition) => sameCoupon(definition, first))) {
            coupons.push({
                code,
                discountRateBps: first.discountRateBps,
                category: first.category,
                expired: first.expired,
            });
            continue;
        }
        const variants = definitions.map(
            (definition) => `${definition.customerId}: ${describeCoupon(definition)}`,
        );
        problems.push({
            record: `coupon ${code}`,
            message: `conflicting definitions (${variants.join("; ")})`,
        });
    }
    return coupons;
}

function planProducts(input: unknown, problems: SeedProblem[]) {
    const rows = type("unknown[]")(input);
    if (rows instanceof type.errors) {
        problems.push({ record: "products", message: "must be an array" });
        return [];
    }

    const products: SeedProduct[] = [];
    const ids = new Set<string>();

    for (const [index, row] of rows.entries()) {
        const parsed = SuppliedProduct(row);
        if (parsed instanceof type.errors) {
            problems.push({ record: `products[${index}]`, message: parsed.summary });
            continue;
        }

        const record = `product ${JSON.stringify(parsed.id)}`;
        if (parsed.id.trim() === "" || parsed.id.trim() !== parsed.id) {
            problems.push({
                record: `products[${index}]`,
                message: "id must be non-empty without surrounding whitespace",
            });
            continue;
        }
        if (ids.has(parsed.id)) {
            problems.push({ record, message: "duplicate product id" });
            continue;
        }
        if (parsed.name.trim() === "") {
            problems.push({ record, message: "name must not be empty" });
            continue;
        }
        if (parsed.inStock < 0 && !parsed.allowSellingWhenOutOfStock) {
            problems.push({
                record,
                message: "negative inStock requires allowSellingWhenOutOfStock",
            });
            continue;
        }

        ids.add(parsed.id);
        products.push({
            id: parsed.id,
            name: parsed.name,
            shortDescription: parsed.shortDescription,
            category: parsed.category,
            inStock: parsed.inStock,
            allowSellingWhenOutOfStock: parsed.allowSellingWhenOutOfStock,
            priceGbpMinor:
                parsed.priceList.gbpMinor === undefined ? null : BigInt(parsed.priceList.gbpMinor),
            priceEurMinor:
                parsed.priceList.eurMinor === undefined ? null : BigInt(parsed.priceList.eurMinor),
        });
    }

    return products;
}

export function planSeed(source: SeedSource): ResultValue<SeedPlan, SeedProblem[]> {
    const problems: SeedProblem[] = [];
    const { customers, coupons: couponOrigins } = planCustomers(source.customers, problems);
    const coupons = planCoupons(couponOrigins, problems);
    const products = planProducts(source.products, problems);

    if (problems.length > 0) return Result.err(problems);
    return Result.ok({ customers, products, coupons });
}
