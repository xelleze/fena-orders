import { expect, test } from "@playwright/test";
import { moveDeadline, placeOrder } from "./support/backend";
import { customersFor, type Project } from "./support/customers";

test("counts down to the payment deadline, then shows the order as expired", async ({ page, request }) => {
    const { irish } = customersFor(test.info().project.name as Project);
    const order = await placeOrder(request, irish.email, [{ productId: "syn-prd-004", quantity: 1 }]);
    await moveDeadline(order.id, 6);

    await page.goto(`/orders/${order.id}`);
    await expect(page.getByRole("heading", { name: "Complete your payment" })).toBeVisible();
    await expect(page.getByTestId("payment-countdown")).toHaveText(/^0:0[0-6]$/u);

    await expect(page.getByRole("heading", { name: "This order has expired" })).toBeVisible({
        timeout: 15_000,
    });
    await expect(page.getByText("Nothing was charged")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Simulate/u })).toHaveCount(0);

    await page.goto(`/manage/orders/${order.id}`);
    await expect(page.getByTestId("order-status")).toContainText("Expired");
    await expect(page.getByText("The order expired unpaid. Nothing was charged.")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Refund/u })).toHaveCount(0);

    await page.goto(`/orders/${order.id}`);
    await page.getByRole("button", { name: "Start a new order with these items" }).click();
    await expect(page).toHaveURL(/\/cart$/u);
    await expect(page.getByText("Noise-Cancelling Headphones")).toBeVisible();
});

test("counts down on the server's clock when the browser's clock is wrong", async ({ page, request }) => {
    const { irish } = customersFor(test.info().project.name as Project);
    const order = await placeOrder(request, irish.email, [{ productId: "syn-prd-004", quantity: 1 }]);
    await page.clock.install({ time: Date.now() + 6 * 60_000 });

    await page.goto(`/orders/${order.id}`);

    await expect(page.getByTestId("payment-countdown")).toHaveText(/^(9|10):\d\d$/u);
    await expect(page.getByRole("heading", { name: "Complete your payment" })).toBeVisible();
});
