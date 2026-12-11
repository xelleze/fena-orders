import { randomUUID } from "node:crypto";
import { type APIRequestContext, expect } from "@playwright/test";
import { Client } from "pg";
import { API_URL, E2E_DATABASE_URL } from "./environment";

type Item = { productId: string; quantity: number };

/** Places an order through the real API, as the checkout does: preview, then confirm its fingerprint. */
export async function placeOrder(request: APIRequestContext, email: string, items: Item[]) {
    const preview = await request.post(`${API_URL}/checkout/preview`, { data: { email, items } });
    expect(preview.status()).toBe(200);
    const { fingerprint } = (await preview.json()) as { fingerprint: string };

    const created = await request.post(`${API_URL}/orders`, {
        data: { email, items, fingerprint },
        headers: { "idempotency-key": randomUUID() },
    });
    expect(created.status()).toBe(201);
    return (await created.json()) as { id: string; totals: { totalMinor: number } };
}

export async function payOrder(request: APIRequestContext, orderId: string) {
    const paid = await request.post(`${API_URL}/orders/${orderId}/payments`, {
        data: { simulate: "success" },
        headers: { "idempotency-key": randomUUID() },
    });
    expect(paid.status()).toBe(201);
}

async function withDatabase<T>(run: (client: Client) => Promise<T>) {
    const client = new Client({ connectionString: E2E_DATABASE_URL });
    await client.connect();
    try {
        return await run(client);
    } finally {
        await client.end();
    }
}

/** Brings the payment deadline forward, keeping the ten-minute window the schema requires. */
export function moveDeadline(orderId: string, secondsFromNow: number) {
    return withDatabase((client) =>
        client.query(
            `UPDATE orders
             SET expires_at = now() + make_interval(secs => $2),
                 created_at = now() + make_interval(secs => $2) - interval '10 minutes'
             WHERE id = $1 AND status = 'pending_payment'`,
            [orderId, secondsFromNow],
        ),
    );
}

export function raiseGbpPrice(productId: string, byMinor: number) {
    return withDatabase((client) =>
        client.query("UPDATE products SET price_gbp_minor = price_gbp_minor + $2 WHERE id = $1", [
            productId,
            byMinor,
        ]),
    );
}

/** Records a refund request as the worker leaves it after its last attempt failed. */
export function recordFailedRefund(orderId: string) {
    return withDatabase((client) =>
        client.query(
            `INSERT INTO refund_requests (payment_attempt_id, status, attempt_count, failure_code, completed_at)
             SELECT id, 'failed', 5, 'provider_unavailable', now()
             FROM payment_attempts WHERE order_id = $1 AND status = 'succeeded'`,
            [orderId],
        ),
    );
}
