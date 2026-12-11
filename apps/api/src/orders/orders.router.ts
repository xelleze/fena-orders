import { runIdempotently, type StoredResponse } from "@orders/application/idempotency";
import {
    createOrderRequestHash,
    getOrder,
    type OrderDependencies,
    type OrderView,
    type PaymentView,
    payOrder,
    payOrderRequestHash,
    placeOrder,
    prepareOrder,
} from "@orders/application/orders";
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

function toExecution<T>(result: ResultValue<T, unknown>) {
    if (result.ok) return { response: { status: 201, body: result.value }, commit: true };
    const { httpStatus, body } = describeError(result.error);
    return { response: { status: httpStatus, body }, commit: false };
}

function respond<T>(
    response: StoredResponse,
    replayed: boolean,
    set: { headers: Record<string, unknown> },
) {
    set.headers["cache-control"] = "no-store";
    if (replayed) set.headers["idempotent-replayed"] = "true";
    if (response.status === 201) return status(201, response.body as T);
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
            return respond<OrderView>(outcome.value.response, outcome.value.replayed, set);
        },
    )
    .get("/:id", { params: OrderParams }, async function getOrderRoute({ params, set }) {
        set.headers["cache-control"] = "no-store";
        const result = await getOrder(orders.db, params.id);
        if (!result.ok) return errorResponse(result.error);
        return result.value;
    })
    .post(
        "/:id/payments",
        { params: OrderParams, body: PaymentBody, headers: IdempotencyHeaders },
        async function payOrderRoute({ params, body, headers, set }) {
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
                    execute: async (tx) => toExecution(await payOrder(orders, tx, input)),
                },
            );
            if (!outcome.ok) return errorResponse(outcome.error);
            return respond<PaymentView>(outcome.value.response, outcome.value.replayed, set);
        },
    );
