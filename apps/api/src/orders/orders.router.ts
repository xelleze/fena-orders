import { hashRequest, runIdempotently, type StoredResponse } from "@orders/application/idempotency";
import { retryNotification } from "@orders/application/notifications";
import { getOrderDetails, listOrders } from "@orders/application/order-management";
import {
    createOrderRequestHash,
    type OrderDependencies,
    type OrderView,
    type PaymentView,
    payOrder,
    payOrderRequestHash,
    placeOrder,
    prepareOrder,
} from "@orders/application/orders";
import { requestRefund, retryRefund, type RefundRequestView } from "@orders/application/refunds";
import { MAX_PAGE_SIZE } from "@orders/application/pagination";
import { inTransaction } from "@orders/db/transaction";
import { ORDER_STATUSES } from "@orders/domain/order";
import type { ApiError, ResultValue } from "@orders/errors";
import { simulatedPaymentProvider } from "@orders/providers/simulated-payments";
import { type } from "arktype";
import { Elysia, status } from "elysia";
import { database } from "../utils/database";
import { describeError, errorResponse } from "../utils/errors";
import { exchangeRates } from "../utils/exchange-rates";
import { logger } from "../utils/logger";
import { startedQueue } from "../utils/queue";

const orders: Omit<OrderDependencies, "queue"> = {
    db: database.db,
    exchangeRates,
    logger: logger.child({ component: "orders" }),
    payments: simulatedPaymentProvider,
};

const IdempotencyHeaders = type({ "idempotency-key": /^[!-~]{1,255}$/u });

const OrderItem = type({ productId: "string", quantity: "number", "+": "reject" });

const CreateOrderBody = type({
    email: "string",
    items: OrderItem.array(),
    "couponCodes?": "string[]",
    fingerprint: "string",
    "+": "reject",
});

const OrderParams = type({ id: "string.uuid" });

const PaymentBody = type({ "simulate?": "'success' | 'decline'", "+": "reject" });

const EmptyBody = type({ "+": "reject" }).or("undefined");

const NotificationParams = type({ id: "string.uuid", notificationId: "string.uuid" });

const RefundParams = type({ id: "string.uuid", refundRequestId: "string.uuid" });

const OrderListQuery = type({
    "status?": type.enumerated(...ORDER_STATUSES),
    "search?": "string <= 254",
    "limit?": type("string.integer.parse | number.integer").to(`1 <= number <= ${MAX_PAGE_SIZE}`),
    "cursor?": "string",
    "+": "reject",
});

type SuccessStatus = 201 | 202;

function toExecution<T>(result: ResultValue<T, unknown>, success: SuccessStatus = 201) {
    if (result.ok) return { response: { status: success, body: result.value }, commit: true };
    const { httpStatus, body } = describeError(result.error);
    return { response: { status: httpStatus, body }, commit: false };
}

function respond<T, S extends SuccessStatus>(
    success: S,
    response: StoredResponse,
    replayed: boolean,
    set: { headers: Record<string, unknown> },
) {
    set.headers["cache-control"] = "no-store";
    if (replayed) set.headers["idempotent-replayed"] = "true";
    if (response.status === success) return status(success, response.body as T);
    return status(response.status as 404 | 409 | 422 | 500 | 503, response.body as ApiError);
}

export const ordersRouter = new Elysia({ prefix: "/orders" })
    .post(
        "/",
        { body: CreateOrderBody, headers: IdempotencyHeaders },
        async function createOrderRoute({ body, headers, set }) {
            const queue = await startedQueue();
            if (!queue.ok) return errorResponse(queue.error);
            const outcome = await runIdempotently(
                orders.db,
                {
                    operation: "orders.create",
                    key: headers["idempotency-key"],
                    requestHash: createOrderRequestHash(body),
                },
                {
                    prepare: () => prepareOrder(orders, body),
                    execute: async (tx, prepared) =>
                        toExecution(
                            prepared.ok
                                ? await placeOrder({ queue: queue.value }, tx, prepared.value)
                                : prepared,
                        ),
                },
            );
            if (!outcome.ok) return errorResponse(outcome.error);
            return respond<OrderView, 201>(
                201,
                outcome.value.response,
                outcome.value.replayed,
                set,
            );
        },
    )
    .get("/", { query: OrderListQuery }, async function listOrdersRoute({ query, set }) {
        set.headers["cache-control"] = "no-store";
        const result = await listOrders(orders.db, query);
        if (!result.ok) return errorResponse(result.error);
        return result.value;
    })
    .get("/:id", { params: OrderParams }, async function getOrderRoute({ params, set }) {
        set.headers["cache-control"] = "no-store";
        const result = await getOrderDetails(orders.db, params.id);
        if (!result.ok) return errorResponse(result.error);
        return result.value;
    })
    .post(
        "/:id/payments",
        { params: OrderParams, body: PaymentBody, headers: IdempotencyHeaders },
        async function payOrderRoute({ params, body, headers, set }) {
            const queue = await startedQueue();
            if (!queue.ok) return errorResponse(queue.error);
            const input = { orderId: params.id, simulate: body.simulate ?? "success" } as const;
            const outcome = await runIdempotently(
                orders.db,
                {
                    operation: "orders.pay",
                    key: headers["idempotency-key"],
                    requestHash: payOrderRequestHash(input),
                },
                {
                    prepare: () => Promise.resolve(null),
                    execute: async (tx) =>
                        toExecution(await payOrder({ ...orders, queue: queue.value }, tx, input)),
                },
            );
            if (!outcome.ok) return errorResponse(outcome.error);
            return respond<PaymentView, 201>(
                201,
                outcome.value.response,
                outcome.value.replayed,
                set,
            );
        },
    )
    .post(
        "/:id/refunds",
        { params: OrderParams, body: EmptyBody, headers: IdempotencyHeaders },
        async function requestRefundRoute({ params, headers, set }) {
            const queue = await startedQueue();
            if (!queue.ok) return errorResponse(queue.error);
            const outcome = await runIdempotently(
                orders.db,
                {
                    operation: "orders.refund",
                    key: headers["idempotency-key"],
                    requestHash: hashRequest({ orderId: params.id }),
                },
                {
                    prepare: () => Promise.resolve(null),
                    execute: async (tx) =>
                        toExecution(
                            await requestRefund({ queue: queue.value }, tx, params.id),
                            202,
                        ),
                },
            );
            if (!outcome.ok) return errorResponse(outcome.error);
            return respond<RefundRequestView, 202>(
                202,
                outcome.value.response,
                outcome.value.replayed,
                set,
            );
        },
    )
    .post(
        "/:id/refunds/:refundRequestId/retry",
        { params: RefundParams, body: EmptyBody },
        async function retryRefundRoute({ params, set }) {
            set.headers["cache-control"] = "no-store";
            const queue = await startedQueue();
            if (!queue.ok) return errorResponse(queue.error);
            const result = await inTransaction(orders.db, (tx) =>
                retryRefund({ queue: queue.value }, tx, {
                    orderId: params.id,
                    refundRequestId: params.refundRequestId,
                }),
            );
            if (!result.ok) return errorResponse(result.error);
            return status(202, result.value);
        },
    )
    .post(
        "/:id/notifications/:notificationId/retry",
        { params: NotificationParams, body: EmptyBody },
        async function retryNotificationRoute({ params, set }) {
            set.headers["cache-control"] = "no-store";
            const queue = await startedQueue();
            if (!queue.ok) return errorResponse(queue.error);
            const result = await inTransaction(orders.db, (tx) =>
                retryNotification({ queue: queue.value }, tx, {
                    orderId: params.id,
                    notificationId: params.notificationId,
                }),
            );
            if (!result.ok) return errorResponse(result.error);
            return status(202, result.value);
        },
    );
