import { expect, test } from "@playwright/test";
import { accessible, noOverflow, signIn, watch } from "./helpers";

const PRODUCT = "/products/original-pure-chiffon-saree-adorned-with-gold-mukesh";
const PUBLIC = ["/", "/collections", PRODUCT, "/appointments", "/about", "/contact", "/no-such-page"];
const ADMIN = ["/admin", "/admin/appointments", "/admin/products", "/admin/products/new", "/admin/categories", "/admin/visuals", "/admin/media", "/admin/account"];
const SIZES = { phone: [375, 812], small: [320, 640], tablet: [768, 1024], desktop: [1366, 900] } as const;
const SHOTS = process.env.KK_SHOTS; // folder for screenshots, when someone wants to look at them

for (const [size, [width, height]] of Object.entries(SIZES)) {
  test.describe(size, () => {
    test.use({ viewport: { width, height } });

    test("public pages", async ({ page }) => {
      const problems = watch(page);
      const failures: string[] = [];
      for (const path of PUBLIC) {
        await page.goto(path);
        await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {}); // Turnstile keeps a connection open
        await expect(page.locator("h1")).toHaveCount(1);
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/${size}${path.replaceAll("/", "_").slice(0, 24)}.png`, fullPage: true });
        await noOverflow(page).catch((e) => failures.push(`${path}: ${e.message}`));
        if (size === "phone" || size === "desktop") await accessible(page).catch((e) => failures.push(`${path}: ${e.message}`));
      }
      expect(failures.join("\n")).toBe("");
      expect(problems.filter((p) => !p.includes("/no-such-page"))).toEqual([]);
    });

    test("admin pages", async ({ page }) => {
      const problems = watch(page);
      const failures: string[] = [];
      await page.setExtraHTTPHeaders({});
      await signIn(page);
      await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
      for (const path of ADMIN) {
        await page.goto(path);
        await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {}); // Turnstile keeps a connection open
        await expect(page.locator("h1")).toHaveCount(1);
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/${size}${path.replaceAll("/", "_")}.png`, fullPage: true });
        await noOverflow(page).catch((e) => failures.push(`${path}: ${e.message}`));
        if (size === "phone" || size === "desktop") await accessible(page).catch((e) => failures.push(`${path}: ${e.message}`));
      }
      expect(failures.join("\n")).toBe("");
      expect(problems.filter((p) => !p.includes("/auth/me"))).toEqual([]);
    });
  });
}
