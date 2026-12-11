import { NOTIFICATION_STATUSES, NOTIFICATION_TYPES } from "@orders/domain/notification";
import { ORDER_STATUSES } from "@orders/domain/order";
import { PAYMENT_ATTEMPT_STATUSES, REFUND_REQUEST_STATUSES } from "@orders/domain/payment";
import { CURRENCIES, DELIVERY_COUNTRIES, PRODUCT_CATEGORIES } from "@orders/domain/reference";
import { pgEnum } from "drizzle-orm/pg-core";

export const currency = pgEnum("currency", CURRENCIES);
export const deliveryCountry = pgEnum("delivery_country", DELIVERY_COUNTRIES);
export const productCategory = pgEnum("product_category", PRODUCT_CATEGORIES);
export const orderStatus = pgEnum("order_status", ORDER_STATUSES);
export const paymentAttemptStatus = pgEnum("payment_attempt_status", PAYMENT_ATTEMPT_STATUSES);
export const refundRequestStatus = pgEnum("refund_request_status", REFUND_REQUEST_STATUSES);
export const notificationType = pgEnum("notification_type", NOTIFICATION_TYPES);
export const notificationStatus = pgEnum("notification_status", NOTIFICATION_STATUSES);
