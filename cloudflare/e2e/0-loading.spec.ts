import { expect, test } from "@playwright/test";
import { phone } from "./helpers";

// A slow connection: the page's data arrives three seconds after the page itself.
const screens = { laptop: { viewport: { width: 1280, height: 585 } }, "Galaxy S24": phone("Galaxy S24"), "iPhone 15 landscape": phone("iPhone 15 landscape") };
for (const [name, use] of Object.entries(screens)) {
  test.describe(name, () => {
    test.use(use);

    for (const place of ["#how-it-works", "footer"])
    test(`the homepage keeps its place at ${place} while its data loads`, async ({ page }) => {
      await page.addInitScript(() => {
        localStorage.clear(); // a first visit, nothing remembered
        sessionStorage.clear();
        (window as any).moved = 0;
        if (PerformanceObserver.supportedEntryTypes.includes("layout-shift"))
          new PerformanceObserver((l) => l.getEntries().forEach((e: any) => { if (!e.hadRecentInput) (window as any).moved += e.value; })).observe({ type: "layout-shift", buffered: true });
      });
      await page.route("**/api/**", async (r) => { await new Promise((done) => setTimeout(done, 3000)); await r.continue().catch(() => {}); });
      await page.goto("/"); // styles and pictures are there, the data is not
      const target = page.locator(place);
      await target.evaluate((e) => e.scrollIntoView({ behavior: "instant", block: "start" }));
      const before = (await target.boundingBox())!.y;
      await expect(page.locator("#featured-products a.flex").first()).toBeAttached();
      await expect(page.locator("#gallery-strip img").first()).toBeAttached();
      await page.waitForTimeout(500);
      expect(Math.abs((await target.boundingBox())!.y - before), `${place} moved`).toBeLessThan(80); // one line of text more or less
      expect(await page.evaluate(() => (window as any).moved), `layout shift at ${place}`).toBeLessThan(0.1);
    });

    test("the WhatsApp button steps aside while reading and comes back", async ({ page }) => {
      await page.goto("/contact");
      const button = page.getByRole("complementary", { name: "WhatsApp Consultation" });
      await expect(button).toHaveCSS("opacity", "1");
      const to = (y: number) => page.evaluate((y) => scrollTo({ top: y, behavior: "instant" }), y);
      await to(120);
      await page.waitForTimeout(100); // two scrolls, not one
      await to(300);
      await expect(button).toHaveCSS("opacity", "0");
      await expect(page.locator("header a[href*='wa.me']").first()).toBeVisible(); // WhatsApp is always one tap away
      await page.waitForTimeout(200); // on a busy computer 300 and 200 could arrive as one scroll down from 120
      await to(200);
      await expect(button).toHaveCSS("opacity", "1");
      await to(99999);
      await expect(button).toHaveCSS("opacity", "1");
      const a = (await button.getByRole("link").boundingBox())!;
      const covered = await page.locator("footer").evaluate((f, a) => [...f.querySelectorAll("a, p, span, li")].filter((e) => {
        const r = document.createRange(); r.selectNodeContents(e); // the text itself, not its box
        return [...r.getClientRects()].some((b) => b.width > 0 && b.left < a.x + a.width && b.right > a.x && b.top < a.y + a.height && b.bottom > a.y);
      }).map((e) => e.textContent), a);
      expect(covered, "under the button at the end of the page").toEqual([]);
      await to(120);
      await page.waitForTimeout(100); // two scrolls, not one
      await to(300);
      await expect(button).toHaveCSS("opacity", "0");
      await button.getByRole("link").focus();
      await expect(button).toHaveCSS("opacity", "1"); // keyboard users always see it
    });
  });
}
