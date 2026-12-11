import type { api } from "./client";

type Api = typeof api;
type Data<R> = R extends { data: infer D } ? Exclude<D, null> : never;
type Response<F extends (...args: never[]) => unknown> = Data<Awaited<ReturnType<F>>>;

type ProductPage = Response<Api["products"]["get"]>;
export type Product = ProductPage["items"][number];
export type Currency = Product["displayPrice"]["currency"];
export type ProductCategoryFilter = NonNullable<
    NonNullable<Parameters<Api["products"]["get"]>[0]>["query"]
>["category"];

export type Customer = Response<Api["customers"]["identify"]["post"]>;
export type DeliveryCountry = Customer["deliveryCountry"];

export type CheckoutPreview = Response<Api["checkout"]["preview"]["post"]>;
export type IgnoredCouponReason = CheckoutPreview["ignoredCoupons"][number]["reason"];
export type PriceLine = CheckoutPreview["lines"][number];

type OrderPage = Response<Api["orders"]["get"]>;
export type OrderSummary = OrderPage["items"][number];
export type OrderStatus = OrderSummary["status"];
export type PaymentStatus = OrderSummary["paymentStatus"];

export type OrderDetails = Response<ReturnType<Api["orders"]>["get"]>;
export type OrderLine = OrderDetails["lines"][number];
export type RefundStatus = NonNullable<OrderDetails["refund"]["status"]>;
export type Notification = OrderDetails["notifications"][number];
