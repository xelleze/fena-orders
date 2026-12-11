import { expect, test } from "@playwright/test";
import { payOrder, placeOrder, recordFailedRefund } from "./support/backend";
import { customersFor, type Project } from "./support/customers";

const reference = (id: string) => id.replaceAll("-", "").slice(-8).toUpperCase();

test("finds a paid order, refunds it and follows the asynchronous refund", async ({ page, request }) => {
    const { irish } = customersFor(test.info().project.name as Project);
    const order = await placeOrder(request, irish.email, [{ productId: "syn-prd-004", quantity: 2 }]);
    await payOrder(request, order.id);

    await page.goto("/manage/orders");
    await page.getByLabel("Search orders").fill(reference(order.id));
    await expect(page).toHaveURL(/q=/u);
    await page.getByRole("link", { name: "Confirmed" }).click();
    await expect(page).toHaveURL(/status=confirmed/u);
    await page.getByRole("link", { name: new RegExp(`^Order ${reference(order.id)}`, "u") }).click();

    await expect(page.getByRole("heading", { name: `Order ${reference(order.id)}` })).toBeVisible();
    const status = page.getByTestId("order-status");
    await expect(status).toContainText("Confirmed");
    await expect(status).toContainText("Paid");
    await expect(page.getByTestId("notification-order_confirmation")).toContainText("Sent", {
        timeout: 20_000,
    });
    const customer = page.getByRole("region", { name: "Customer" });
    await expect(customer).toContainText("Completed orders1");

    await page.getByRole("button", { name: /^Refund €/u }).click();
    const dialog = page.getByRole("dialog", { name: "Refund this order in full?" });
    await expect(dialog).toContainText("Refund this order in full?");
    await dialog.getByRole("button", { name: /^Confirm refund of €/u }).click();
    await expect(dialog).toBeHidden();

    await expect(status).toContainText("Refunded", { timeout: 20_000 });
    await expect(page.getByRole("list", { name: "Refund progress" })).toContainText("Refunded");
    await expect(page.getByRole("button", { name: /^Refund €/u })).toHaveCount(0);
    await expect(page.getByText("The order has been refunded in full.")).toBeVisible();
    await expect(page.getByTestId("notification-refund_confirmation")).toContainText("Sent", {
        timeout: 20_000,
    });

    await page.getByRole("link", { name: "← All orders" }).click();
    await page.getByRole("link", { name: "Refunded" }).click();
    await expect(page.getByRole("link", { name: new RegExp(`^Order ${reference(order.id)}`, "u") })).toBeVisible();
});

test("resends a confirmation email that failed to deliver", async ({ page, request }) => {
    const { bounce } = customersFor(test.info().project.name as Project);
    const order = await placeOrder(request, bounce.email, [{ productId: "syn-prd-007", quantity: 1 }]);
    await payOrder(request, order.id);

    await page.goto(`/manage/orders/${order.id}`);
    const email = page.getByTestId("notification-order_confirmation");
    await expect(email).toContainText("Failed", { timeout: 20_000 });
    await expect(email).toContainText("cycle 1");
    await expect(page.getByTestId("order-status")).toContainText("Paid");

    await email.getByRole("button", { name: "Resend email" }).click();
    await expect(email).toContainText("cycle 2");
    await expect(email).toContainText("Failed", { timeout: 20_000 });
    await expect(page.getByTestId("order-status")).toContainText("Confirmed");
});

test("recovers a failed refund by retrying the original request", async ({ page, request }) => {
    const { irish } = customersFor(test.info().project.name as Project);
    const order = await placeOrder(request, irish.email, [{ productId: "syn-prd-007", quantity: 1 }]);
    await payOrder(request, order.id);
    await recordFailedRefund(order.id);

    await page.goto(`/manage/orders/${order.id}`);
    const status = page.getByTestId("order-status");
    await expect(status).toContainText("Confirmed");
    await expect(status).toContainText("Paid");
    await expect(status).toContainText("Refund failed");
    await expect(page.getByRole("button", { name: /^Refund €/u })).toHaveCount(0);
    await expect(page.getByText("The refund failed. Retry it from the refund section.")).toBeVisible();

    const refund = page.getByRole("region", { name: "Refund" });
    await expect(refund).toContainText("last error: provider_unavailable");
    await refund.getByRole("button", { name: "Retry refund" }).click();

    await expect(status).toContainText("Refunded", { timeout: 20_000 });
    await expect(refund).toContainText("cycle 2");
    await expect(refund.getByRole("button", { name: "Retry refund" })).toHaveCount(0);
    await expect(page.getByTestId("notification-refund_confirmation")).toContainText("Sent", {
        timeout: 20_000,
    });
});
