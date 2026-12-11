import { expect, type Page, test } from "@playwright/test";
import { raiseGbpPrice } from "./support/backend";
import { customersFor, type Project } from "./support/customers";

const customers = () => customersFor(test.info().project.name as Project);

async function identify(page: Page, email: string) {
    await page.getByLabel("Email address").fill(email);
    await page.getByRole("button", { name: "Continue" }).click();
}

async function applyCoupon(page: Page, code: string) {
    await page.getByLabel("Coupon code").fill(code);
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByTestId(`coupon-${code}`)).toBeVisible();
}

test("checks out with coupons, recovers from a declined payment and confirms the order", async ({ page }) => {
    const { shopper } = customers();

    await page.goto("/");
    await page.getByRole("link", { name: "Furniture" }).click();
    await expect(page).toHaveURL(/category=furniture/u);
    await expect(page.getByRole("heading", { name: "Walnut Bookshelf" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add Walnut Bookshelf to cart" })).toBeDisabled();
    await page.getByRole("button", { name: "Add Oak Dining Table to cart" }).click();

    await page.getByRole("link", { name: "All" }).click();
    await page.getByRole("button", { name: "Load more products" }).click();
    await expect(page.getByText("Not for sale")).toBeVisible();
    await page.getByRole("button", { name: "Add Gift Wrapping to cart" }).click();

    await page.getByRole("link", { name: /^Cart, 2 items$/u }).click();
    await page.getByRole("button", { name: "Increase quantity of Gift Wrapping" }).click();
    await expect(page.getByText("Items (3), excl. VAT")).toBeVisible();
    await page.getByRole("link", { name: "Go to checkout" }).click();

    await identify(page, shopper.email);
    await expect(page.getByText(`Ordering as ${shopper.name}`)).toBeVisible();

    await applyCoupon(page, "FURN15");
    await applyCoupon(page, "WELCOME10");
    await applyCoupon(page, "NOPE42");
    await expect(page.getByTestId("coupon-FURN15")).toContainText("Applied");
    await expect(page.getByTestId("coupon-WELCOME10")).toContainText("Applied");
    await expect(page.getByTestId("coupon-NOPE42")).toContainText("Code not recognised");

    const summary = page.getByRole("region", { name: "Order summary" });
    await expect(summary.getByText("Shipping")).toBeVisible();
    await expect(summary.getByText("Free")).toBeVisible();
    await expect(summary.getByText("VAT (20%)")).toBeVisible();
    await expect(summary.getByTestId("order-total")).toHaveText("£464.54");

    await page.getByRole("button", { name: /^Place order · £464\.54$/u }).click();
    await expect(page.getByRole("heading", { name: "Complete your payment" })).toBeVisible();
    await expect(page).toHaveURL(/\/orders\/[\da-f-]{36}$/u);
    await expect(page.getByTestId("payment-countdown")).toHaveText(/^(10:00|9:[0-5]\d)$/u);
    await expect(page.getByRole("link", { name: /^Cart, 0 items$/u })).toBeVisible();

    await page.getByRole("button", { name: "Simulate declined payment" }).click();
    await expect(page.getByText("Payment declined")).toBeVisible();
    await expect(page.getByRole("list", { name: "Payment attempts" })).toContainText("Declined");

    await page.getByRole("button", { name: /^Simulate successful payment/u }).click();
    await expect(page.getByRole("heading", { name: "Order confirmed" })).toBeVisible();
    await expect(page.getByText("We’ve received your payment of £464.54")).toBeVisible();
    await expect(page.getByTestId("email-order_confirmation")).toContainText("Sent", {
        timeout: 20_000,
    });
});

test("clears a failed customer lookup when the email changes", async ({ page }) => {
    await page.goto("/?category=electronics");
    await page.getByRole("button", { name: "Add 27-inch 4K Monitor to cart" }).click();
    await page.getByRole("link", { name: /^Cart, 1 item$/u }).click();
    await page.getByRole("link", { name: "Go to checkout" }).click();

    await identify(page, "nobody@example.com");
    const notFound = page.getByText("We couldn't find a customer with that email.");
    await expect(notFound).toBeVisible();
    await page.getByLabel("Email address").fill("not-an-email");
    await expect(notFound).toBeHidden();
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page.getByText("Enter a valid email address")).toBeVisible();
    await expect(notFound).toBeHidden();
});

test("asks the customer to confirm again when the price changes before ordering", async ({ page }) => {
    const { shopper } = customers();

    await page.goto("/?category=electronics");
    await page.getByRole("button", { name: "Add 27-inch 4K Monitor to cart" }).click();
    await page.getByRole("link", { name: /^Cart, 1 item$/u }).click();
    await page.getByRole("link", { name: "Go to checkout" }).click();
    await identify(page, shopper.email);

    const total = page.getByRole("region", { name: "Order summary" }).getByTestId("order-total");
    await expect(total).toHaveText(/^£\d/u);
    const before = await total.textContent();

    await raiseGbpPrice("syn-prd-006", 1000);
    await page.getByRole("button", { name: /^Place order/u }).click();

    await expect(page.getByText("Please review your updated total")).toBeVisible();
    await expect(page.getByText(`Your total changed from ${before}`)).toBeVisible();
    await expect(total).not.toHaveText(before ?? "");
    await expect(page.getByRole("heading", { name: "Checkout" })).toBeVisible();

    await page.getByRole("button", { name: /^Confirm and place order/u }).click();
    await expect(page.getByRole("heading", { name: "Complete your payment" })).toBeVisible();
});
