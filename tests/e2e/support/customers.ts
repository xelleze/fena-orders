export const PROJECTS = ["desktop", "mobile"] as const;
export type Project = (typeof PROJECTS)[number];

const WELCOME10 = { code: "WELCOME10", expired: false, discountPercentage: 10, category: null };
const FURN15 = { code: "FURN15", expired: false, discountPercentage: 15, category: "furniture" };
const TECH20 = { code: "TECH20", expired: false, discountPercentage: 20, category: "electronics" };

/** Each Playwright project gets its own customers, so coupon redemptions never collide. */
export function customersFor(project: Project) {
    const label = project === "desktop" ? "Desktop" : "Mobile";
    return {
        shopper: {
            id: `e2e-${project}-shopper`,
            name: `Sam ${label}`,
            email: `shopper.${project}@example.com`,
            deliveryCountry: "GB",
            orderCurrency: "GBP",
            completedOrdersCount: 2,
            abandonedOrdersCount: 0,
            discountCoupons: [WELCOME10, FURN15],
        },
        irish: {
            id: `e2e-${project}-irish`,
            name: `Aoife ${label}`,
            email: `irish.${project}@example.ie`,
            deliveryCountry: "IE",
            orderCurrency: "EUR",
            completedOrdersCount: 0,
            abandonedOrdersCount: 0,
            discountCoupons: [TECH20],
        },
        bounce: {
            id: `e2e-${project}-bounce`,
            name: `Bo ${label}`,
            email: `bounce.${project}+email-bounce@example.com`,
            deliveryCountry: "GB",
            orderCurrency: "GBP",
            completedOrdersCount: 0,
            abandonedOrdersCount: 0,
            discountCoupons: [],
        },
    };
}
