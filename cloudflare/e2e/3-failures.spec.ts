import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

test("booking: a blocked security check is explained and the form cannot be sent", async ({ page }) => {
  await page.route("https://challenges.cloudflare.com/**", (r) => r.abort());
  await page.goto("/appointments");
  await expect(page.getByRole("alert")).toContainText("book with us on WhatsApp");
  await expect(page.locator("#submit-appointment")).toBeDisabled();
});

test("booking: a server refusal keeps what the visitor typed", async ({ page }) => {
  await page.route("**/api/appointments", (r) => r.fulfill({ status: 429, json: { success: false, message: "Too many requests. Please wait a minute." } }));
  await page.goto("/appointments");
  await page.getByLabel(/^Full Name/).fill("Test Visitor");
  await page.getByLabel(/WhatsApp \/ Phone/).fill("0300-1234567");
  await page.locator("input[type=date]").fill("2027-03-15");
  await expect(page.locator("#submit-appointment")).toBeEnabled({ timeout: 20_000 });
  await page.locator("#submit-appointment").click();
  await expect(page.getByText("Too many requests.")).toBeVisible();
  await expect(page.getByLabel(/^Full Name/)).toHaveValue("Test Visitor");
  await expect(page.locator("#submit-appointment")).toBeEnabled({ timeout: 20_000 }); // a fresh token was fetched
});

test("public pages stay usable when the API is down, and can retry", async ({ page }) => {
  await page.route("**/api/**", (r) => r.abort());
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Every Stitch");
  await expect(page.getByText("Unable to load collection categories")).toBeVisible();
  await page.goto("/collections");
  await expect(page.getByRole("alert")).toContainText("Unable to load products");
  await page.unroute("**/api/**");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator("article")).not.toHaveCount(0);
});

test("admin pages say so when data cannot be loaded, and can retry", async ({ page }) => {
  await signIn(page);
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  await page.route(/\/api\/admin\/(stats|products|categories|appointments|homepage|media)/, (r) => r.abort());
  for (const path of ["/admin", "/admin/products", "/admin/categories", "/admin/appointments", "/admin/visuals", "/admin/media"]) {
    await page.goto(path);
    await expect(page.getByRole("alert")).toContainText("could not be loaded");
  }
  await page.unroute(/\/api\/admin\/(stats|products|categories|appointments|homepage|media)/);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("keyboard: skip link, menu and dialog", async ({ page, browserName }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  if (browserName === "webkit") await page.getByRole("link", { name: "Skip to content" }).focus(); // Safari's Tab key passes over links unless its owner switches that on
  else await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.getByRole("button", { name: "Open menu" }).click();
  await expect(page.getByRole("dialog", { name: /menu/i })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
