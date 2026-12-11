import type { DB } from "@orders/db";
import type { DbError } from "@orders/db/errors";
import { findOrderNotifications } from "@orders/db/queries/notifications";
import { findOrder, listOrderPage } from "@orders/db/queries/orders";
import { findOrderRefunds } from "@orders/db/queries/refunds";
import type { NotificationStatus, NotificationType } from "@orders/domain/notification";
import type { OrderStatus } from "@orders/domain/order";
import type { RefundRequestStatus } from "@orders/domain/payment";
import type { Currency } from "@orders/domain/reference";
import { InvalidInputError, NotFoundError, Result, type ResultValue } from "@orders/errors";
import { toOrderView, type OrderView } from "./orders";
import { DEFAULT_PAGE_SIZE, decodeCursor, encodeCursor } from "./pagination";

export type PaymentStatus = "pending" | "paid" | "expired" | "refunded";
export type OrderAction = "pay" | "refund";

export type NotificationView = {
    id: string;
    type: NotificationType;
    status: NotificationStatus;
    recipientEmail: string;
    attemptCount: number;
    executionGeneration: number;
    lastFailureCode: string | null;
    sentAt: string | null;
    createdAt: string;
    availableActions: "retry"[];
};

export type OrderDetails = Omit<OrderView, "customer"> & {
    paymentStatus: PaymentStatus;
    refundedAt: string | null;
    customer: {
        id: string;
        name: string;
        email: string;
        completedOrdersCount: number;
        abandonedOrdersCount: number;
    };
    refund: {
        status: RefundRequestStatus | null;
        refundableUntil: string | null;
        requests: {
            id: string;
            status: RefundRequestStatus;
            attemptCount: number;
            failureCode: string | null;
            executionGeneration: number;
            requestedAt: string;
            completedAt: string | null;
            availableActions: "retry"[];
        }[];
        completed: {
            id: string;
            refundRequestId: string;
            amountMinor: number;
            currency: Currency;
            completedAt: string;
        } | null;
    };
    notifications: NotificationView[];
    availableActions: OrderAction[];
    /** The database time the status and actions were decided at; clients use it to correct their clock. */
    serverTime: string;
};

const PAYMENT_STATUS: Record<OrderStatus, PaymentStatus> = {
    pending_payment: "pending",
    confirmed: "paid",
    expired: "expired",
    refunded: "refunded",
};

const isoOrNull = (date: Date | null) => (date === null ? null : date.toISOString());

export async function getOrderDetails(
    db: DB,
    orderId: string,
): Promise<ResultValue<OrderDetails, NotFoundError | DbError>> {
    const found = await findOrder(db, orderId);
    if (!found.ok) return found;
    if (found.value === undefined) return Result.err(new NotFoundError());
    const refunds = await findOrderRefunds(db, orderId);
    if (!refunds.ok) return refunds;
    const notifications = await findOrderNotifications(db, orderId);
    if (!notifications.ok) return notifications;

    const { order } = found.value;
    const view = toOrderView(found.value);
    const { requests, refund } = refunds.value;
    const latest = requests.at(-1)?.status ?? null;

    const availableActions: OrderAction[] = [];
    if (view.status === "pending_payment") availableActions.push("pay");
    if (view.status === "confirmed" && order.refundWindowOpen && requests.length === 0) {
        availableActions.push("refund");
    }

    return Result.ok({
        ...view,
        paymentStatus: PAYMENT_STATUS[view.status],
        refundedAt: isoOrNull(order.refundedAt),
        customer: {
            id: order.customerId,
            name: order.customerName,
            email: order.customerEmail,
            completedOrdersCount: order.completedOrdersCount,
            abandonedOrdersCount: order.abandonedOrdersCount,
        },
        refund: {
            status: latest,
            refundableUntil: isoOrNull(order.refundableUntil),
            requests: requests.map((request) => ({
                id: request.id,
                status: request.status,
                attemptCount: request.attemptCount,
                failureCode: request.failureCode,
                executionGeneration: request.executionGeneration,
                requestedAt: request.requestedAt.toISOString(),
                completedAt: isoOrNull(request.completedAt),
                availableActions:
                    request.status === "failed" && view.status === "confirmed" ? ["retry"] : [],
            })),
            completed:
                refund === null
                    ? null
                    : {
                          id: refund.id,
                          refundRequestId: refund.refundRequestId,
                          amountMinor: Number(refund.amountMinor),
                          currency: refund.currency,
                          completedAt: refund.completedAt.toISOString(),
                      },
        },
        notifications: notifications.value.map((notification) => ({
            id: notification.id,
            type: notification.type,
            status: notification.status,
            recipientEmail: notification.recipientEmail,
            attemptCount: notification.attemptCount,
            executionGeneration: notification.executionGeneration,
            lastFailureCode: notification.lastFailureCode,
            sentAt: isoOrNull(notification.sentAt),
            createdAt: notification.createdAt.toISOString(),
            availableActions: notification.status === "failed" ? ["retry"] : [],
        })),
        availableActions,
        serverTime: order.readAt.toISOString(),
    });
}

export type OrderSummary = {
    id: string;
    status: OrderStatus;
    paymentStatus: PaymentStatus;
    refundStatus: RefundRequestStatus | null;
    customer: { name: string; email: string };
    currency: Currency;
    totalMinor: number;
    createdAt: string;
    paidAt: string | null;
};

export type OrderPage = { items: OrderSummary[]; nextCursor: string | null };

export type ListOrdersInput = {
    status?: OrderStatus | undefined;
    search?: string | undefined;
    limit?: number | undefined;
    cursor?: string | undefined;
};

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;

export async function listOrders(
    db: DB,
    input: ListOrdersInput,
): Promise<ResultValue<OrderPage, InvalidInputError | DbError>> {
    const limit = input.limit ?? DEFAULT_PAGE_SIZE;
    let afterId: string | undefined;
    if (input.cursor !== undefined) {
        const decoded = decodeCursor(input.cursor);
        if (!decoded.ok) return decoded;
        if (!UUID.test(decoded.value)) {
            return Result.err(new InvalidInputError("The pagination cursor is invalid."));
        }
        afterId = decoded.value;
    }
    const search = input.search?.trim();

    const rows = await listOrderPage(db, {
        status: input.status,
        search: search === "" ? undefined : search,
        afterId,
        limit,
    });
    if (!rows.ok) return rows;

    const page = rows.value.slice(0, limit);
    const last = page.at(-1);
    return Result.ok({
        items: page.map((row) => {
            const status = row.overdue ? "expired" : row.status;
            return {
                id: row.id,
                status,
                paymentStatus: PAYMENT_STATUS[status],
                refundStatus: row.refundStatus,
                customer: { name: row.customerName, email: row.customerEmail },
                currency: row.currency,
                totalMinor: Number(row.totalMinor),
                createdAt: row.createdAt.toISOString(),
                paidAt: isoOrNull(row.paidAt),
            };
        }),
        nextCursor: rows.value.length > limit && last !== undefined ? encodeCursor(last.id) : null,
    });
}
