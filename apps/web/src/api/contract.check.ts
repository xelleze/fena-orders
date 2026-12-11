import type { ApiError } from "@orders/errors";
import type { api } from "./client";

type Equal<A, B> =
    (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

type Api = typeof api;
type Data<R> = R extends { data: infer D } ? Exclude<D, null> : never;
type ErrorFor<R, S extends number> = R extends { error: infer E }
    ? Extract<E, { status: S }>
    : never;

type Currency = "GBP" | "EUR";
type Category = "furniture" | "electronics" | null;

type Conversion = {
    sourceCurrency: Currency;
    sourceUnitPriceMinor: number;
    exchangeRate: string;
    direction: "GBP_TO_EUR" | "EUR_TO_GBP";
    provider: string;
    observedOn: string;
};

type DisplayPrice =
    | {
          status: "available";
          currency: Currency;
          unitPriceMinor: number;
          conversion: Conversion | null;
      }
    | { status: "unavailable"; currency: Currency; reason: "no_price" | "fx_unavailable" };

type Product = {
    id: string;
    name: string;
    shortDescription: string;
    category: Category;
    availableQuantity: number;
    allowSellingWhenOutOfStock: boolean;
    priceList: { gbpMinor: number | null; eurMinor: number | null };
    displayPrice: DisplayPrice;
};

type ListProducts = Awaited<ReturnType<Api["products"]["get"]>>;
type GetProduct = Awaited<ReturnType<ReturnType<Api["products"]>["get"]>>;
type IdentifyCustomer = Awaited<ReturnType<Api["customers"]["identify"]["post"]>>;
type PreviewCheckout = Awaited<ReturnType<Api["checkout"]["preview"]["post"]>>;
type Preview = Data<PreviewCheckout>;

export type CatalogueContract = [
    Expect<Equal<Data<ListProducts>, { items: Product[]; nextCursor: string | null }>>,
    Expect<Equal<Data<GetProduct>, Product>>,
    Expect<Equal<ErrorFor<GetProduct, 404>["value"], ApiError>>,
    Expect<Equal<ErrorFor<ListProducts, 503>["value"], ApiError>>,
    Expect<Equal<ErrorFor<ListProducts, 500>["value"], ApiError>>,
];

export type CustomerContract = [
    Expect<
        Equal<
            Data<IdentifyCustomer>,
            { name: string; deliveryCountry: "GB" | "IE"; orderCurrency: "GBP" | "EUR" }
        >
    >,
    Expect<Equal<ErrorFor<IdentifyCustomer, 404>["value"], ApiError>>,
];

export type CheckoutContract = [
    Expect<Equal<Preview["fingerprint"], string>>,
    Expect<Equal<Preview["currency"], Currency>>,
    Expect<Equal<Preview["lines"][number]["conversion"], Conversion | null>>,
    Expect<Equal<Preview["lines"][number]["category"], Category>>,
    Expect<
        Equal<
            Preview["ignoredCoupons"][number]["reason"],
            | "unknown"
            | "expired"
            | "invalid_rate"
            | "already_redeemed"
            | "no_matching_products"
            | "no_monetary_benefit"
        >
    >,
    Expect<
        Equal<
            keyof Preview["totals"],
            `${
                | "subtotal"
                | "discount"
                | "discountedSubtotal"
                | "shipping"
                | "shippingVat"
                | "productVat"
                | "vat"
                | "total"}Minor`
        >
    >,
    Expect<ApiError extends ErrorFor<PreviewCheckout, 422>["value"] ? true : false>,
    Expect<Equal<ErrorFor<PreviewCheckout, 503>["value"], ApiError>>,
];

type ListOrders = Awaited<ReturnType<Api["orders"]["get"]>>;
type GetOrder = Awaited<ReturnType<ReturnType<Api["orders"]>["get"]>>;
type RequestRefund = Awaited<ReturnType<ReturnType<Api["orders"]>["refunds"]["post"]>>;
type RetryNotification = Awaited<
    ReturnType<ReturnType<ReturnType<Api["orders"]>["notifications"]>["retry"]["post"]>
>;
type RetryRefund = Awaited<
    ReturnType<ReturnType<ReturnType<Api["orders"]>["refunds"]>["retry"]["post"]>
>;
type OrderStatus = "pending_payment" | "confirmed" | "expired" | "refunded";
type RefundStatus = "pending" | "processing" | "succeeded" | "failed";

export type OrdersContract = [
    Expect<Equal<Data<ListOrders>["nextCursor"], string | null>>,
    Expect<Equal<Data<ListOrders>["items"][number]["status"], OrderStatus>>,
    Expect<Equal<Data<ListOrders>["items"][number]["refundStatus"], RefundStatus | null>>,
    Expect<Equal<Data<GetOrder>["availableActions"], ("pay" | "refund")[]>>,
    Expect<Equal<Data<GetOrder>["notifications"][number]["availableActions"], "retry"[]>>,
    Expect<Equal<Data<GetOrder>["refund"]["status"], RefundStatus | null>>,
    Expect<Equal<Data<RequestRefund>["status"], "pending">>,
    Expect<Equal<ErrorFor<RequestRefund, 409>["value"], ApiError>>,
    Expect<Equal<Data<RetryNotification>["generation"], number>>,
    Expect<Equal<Data<RetryRefund>, { id: string; status: "pending"; generation: number }>>,
    Expect<Equal<Data<GetOrder>["refund"]["requests"][number]["availableActions"], "retry"[]>>,
];

export function requestContract(client: Api) {
    return [
        client.products.get({
            query: { category: "uncategorized", limit: 50, cursor: "c3luLXByZC0wMDM" },
        }),
        client.products.get(),
        client.products({ id: "syn-prd-001" }).get(),
        client.customers.identify.post({ email: "ava.thompson@example.com" }),
        client.products.get({ query: { currency: "EUR" } }),
        client.products({ id: "syn-prd-004" }).get({ query: { currency: "GBP" } }),
        client.checkout.preview.post({
            email: "ava.thompson@example.com",
            items: [{ productId: "syn-prd-001", quantity: 1 }],
            couponCodes: ["WELCOME10"],
        }),
        // @ts-expect-error only GBP and EUR are display currencies
        client.products.get({ query: { currency: "USD" } }),
        client.checkout.preview.post({
            email: "a@b.co",
            // @ts-expect-error quantities are numbers
            items: [{ productId: "x", quantity: "1" }],
        }),
        // @ts-expect-error unknown categories are not part of the contract
        client.products.get({ query: { category: "toys" } }),
        // @ts-expect-error the page size is numeric
        client.products.get({ query: { limit: true } }),
        // @ts-expect-error identification needs an email
        client.customers.identify.post({}),
        // @ts-expect-error products are read-only
        client.products.post({}),
        client.orders.get({ query: { status: "confirmed", search: "ava", limit: 10 } }),
        // @ts-expect-error unknown order statuses are not part of the contract
        client.orders.get({ query: { status: "lost" } }),
    ];
}
