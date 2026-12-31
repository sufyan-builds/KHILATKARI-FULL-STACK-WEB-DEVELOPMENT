import { type Page, expect, test } from "@playwright/test";
import { noOverflow, phone, press, watch } from "./helpers";

// Runs first: 1-admin.spec.ts puts the homepage back to its original single slide.
// Fingers instead of a mouse, on one small Samsung, one tall iPhone, one folded cover screen and one phone on its side.
const PRODUCT = "/products/original-pure-chiffon-saree-adorned-with-gold-mukesh";

async function swipe(page: Page, selector: string, from: number, to: number) {
  const box = (await page.locator(selector).boundingBox())!;
  await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
  const y = 64 + (Math.min(box.height, page.viewportSize()!.height - 64)) / 3; // below the header
  if (page.context().browser()!.browserType().name() !== "chromium") // only Chromium can move a real simulated finger, the others get the page events
    return page.evaluate(([sel, y, a, b]) => {
      const at = (type: string, x: number) => {
        const point = [{ clientX: x, clientY: y }];
        document.querySelector(sel)!.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { touches: point, targetTouches: point, changedTouches: point }));
      };
      at("touchstart", a);
      return new Promise<void>((done) => setTimeout(() => { at("touchmove", b); setTimeout(() => { at("touchend", b); done(); }, 150); }, 150));
    }, [selector, y, box.x + box.width * from, box.x + box.width * to] as const);
  const cdp = await page.context().newCDPSession(page);
  const at = (f: number) => [{ x: box.x + box.width * f, y }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(from) });
  for (let i = 1; i <= 5; i++) {
    await page.waitForTimeout(25); // a quick finger needs about an eighth of a second
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(from + ((to - from) * i) / 5) });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

for (const name of ["Galaxy S24", "iPhone 17 Pro Max", "Galaxy Z Flip 7 Cover", "iPhone 15 landscape"]) {
  test.describe(name, () => {
    const use = phone(name);
    test.use(use);

    test("menu, slideshow and footer", async ({ page }) => {
      const problems = watch(page);
      await page.goto("/");
      const toggle = page.locator("#mobile-menu-toggle");
      for (const [link, heading] of [["Collections", /collection/i], ["About", /heritage/i], ["Private Appointment", /appointment/i], ["Contact", /connect/i]] as const) {
        await toggle.tap();
        const menu = page.getByRole("dialog", { name: "Mobile navigation menu" });
        await expect(menu).toBeVisible();
        await menu.getByRole("link", { name: link }).first().tap();
        await expect(menu).toBeHidden();
        await expect(page.getByRole("heading", { level: 1 })).toContainText(heading);
      }
      await toggle.tap();
      await page.getByRole("dialog").getByRole("link", { name: "Book a Private Appointment" }).tap(); // the end of the menu can be reached
      await expect(page).toHaveURL(/appointments/);

      await page.goto("/");
      const current = page.locator('#hero button[aria-current="true"]');
      await page.getByRole("button", { name: "Pause slideshow" }).tap();
      await expect(current).toHaveAccessibleName(/slide 1 of/);
      await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
      const before = (await page.locator("#hero a").first().boundingBox())!.y;
      await swipe(page, "#hero", 0.8, 0.2);
      await expect(current).toHaveAccessibleName(/slide 2 of/);
      expect(Math.abs((await page.locator("#hero a").first().boundingBox())!.y - before + (await page.evaluate(() => scrollY))), "buttons moved with the slide").toBeLessThan(2);
      await swipe(page, "#hero", 0.2, 0.8);
      await expect(current).toHaveAccessibleName(/slide 1 of/);
      await page.goto("/"); // Chrome drops some taps that follow a simulated swipe, on any page
      await page.getByRole("button", { name: "Pause slideshow" }).tap();
      await press(page, page.locator("#hero button[aria-label^='Go to slide']").last());
      await expect(current).toHaveAccessibleName(/slide (\d+) of \1$/);
      for (const a of await page.locator('a[href*="wa.me"]').all()) expect(await a.getAttribute("href")).toContain("wa.me/923148881856");
      await page.locator("footer a[href='/about']").first().tap();
      await expect(page).toHaveURL(/about/);
      expect(problems).toEqual([]);
    });

    test("categories, product photos and video", async ({ page }) => {
      await page.goto("/collections");
      await page.getByRole("button", { name: "Kamdani", exact: true }).tap();
      await expect(page).toHaveURL(/category=/);
      await page.locator('main a[href^="/products/"]').first().tap();
      await expect(page).toHaveURL(/products\//);
      await page.goto(PRODUCT);
      const photo = page.locator(".product-gallery img[fetchpriority=high]");
      const first = await photo.getAttribute("src");
      await page.getByRole("button", { name: "Show photo 3" }).tap();
      await expect(page.getByRole("button", { name: "Show photo 3" })).toHaveAttribute("aria-pressed", "true");
      expect(await photo.getAttribute("src")).not.toBe(first);
      const box = (await photo.boundingBox())!;
      expect(box.width / box.height).toBeCloseTo(0.75, 1);
      await page.getByRole("button", { name: "Show video 1" }).tap(); // this video is missing at its source: the page must say so and stay usable
      await expect(page.locator(".product-gallery video, .product-gallery :text-matches('video','i')").first()).toBeVisible();
      await noOverflow(page);
      await page.getByRole("link", { name: /Book Private Home Appointment/ }).tap();
      await expect(page).toHaveURL(/appointments\?product=/);
    });
  });
}
