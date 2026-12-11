export const CURRENCIES = ["GBP", "EUR"] as const;
export type Currency = (typeof CURRENCIES)[number];

export const DELIVERY_COUNTRIES = ["GB", "IE"] as const;
export type DeliveryCountry = (typeof DELIVERY_COUNTRIES)[number];

export const PRODUCT_CATEGORIES = ["furniture", "electronics"] as const;
export type ProductCategory = (typeof PRODUCT_CATEGORIES)[number];

export const BASIS_POINTS_PER_WHOLE = 10_000;
