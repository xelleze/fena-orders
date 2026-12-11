/** Hints for reviewers. These match the synthetic seed in packages/db/seed/seed-data/synthetic. */
export const DEMO_CUSTOMERS = [
    { email: "ava.thompson@example.com", description: "UK delivery, pays in GBP" },
    { email: "liam.obrien@example.ie", description: "Ireland delivery, pays in EUR" },
    { email: "noah.walsh@example.com", description: "UK delivery, pays in EUR" },
    { email: "mia.byrne@example.ie", description: "Ireland delivery, pays in GBP" },
] as const;

export const DEMO_COUPONS = "WELCOME10, FURN15, TECH20, LOYAL12 and SUMMER25 (expired)";
