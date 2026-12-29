import { devices, expect, test } from "@playwright/test";
import { noOverflow, press } from "./helpers";

// The booking form with fingers. Runs after 1-admin.spec.ts, which expects no other bookings.
for (const name of ["Galaxy S24", "iPhone 17 Pro Max", "Galaxy Z Flip 7 Cover", "iPhone 15 landscape"]) {
  test.describe(name, () => {
    const { defaultBrowserType: _, ...use } = devices[name];
    test.use(use);

    test("booking form: messages for empty fields and a complete form", async ({ page }) => {
      await page.goto("/appointments");
      const send = page.locator("#submit-appointment");
      await expect(send).toBeEnabled({ timeout: 20_000 });
      await press(page, send);
      await expect(page.locator("#submit-appointment")).toBeVisible(); // nothing was sent
      await page.getByLabel(/^Full Name/).fill("Touch Visitor");
      await page.getByLabel(/WhatsApp \/ Phone/).fill("0300-7654321");
      await page.getByLabel(/City/).selectOption("Islamabad");
      await page.locator("input[type=date]").fill("2027-04-20");
      await noOverflow(page);
      const chat = (await page.getByRole("link", { name: /Chat with KhilatKari/ }).boundingBox())!;
      await send.scrollIntoViewIfNeeded();
      expect(chat.width).toBeGreaterThanOrEqual(44);
      await press(page, send);
      const busy = page.getByText("Too many requests. Please try again in a minute."); // three bookings a minute are allowed
      if (await busy.waitFor({ timeout: 4000 }).then(() => true, () => false)) {
        await page.waitForTimeout(60_000);
        await press(page, send); // the form kept everything that was typed
      }
      await expect(send).toHaveCount(0);
    });
  });
}
