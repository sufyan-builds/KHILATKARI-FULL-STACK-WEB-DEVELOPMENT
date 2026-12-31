import { AxeBuilder } from "@axe-core/playwright";
import { type Locator, type Page, devices, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const PORT = process.env.KK_PORT ?? "8788";
/** This run's own database folder inside .wrangler */
export const STATE = PORT === "8788" ? "e2e" : `e2e-${PORT}`;
export const PHOTO = fileURLToPath(new URL("../../frontend/public/images/models/model-1.jpg", import.meta.url));
export const admin = (): { username: string; password: string } =>
  JSON.parse(readFileSync(new URL(`../.wrangler/${STATE}/admin.json`, import.meta.url), "utf8"));

export async function signIn(page: Page, password = admin().password) {
  await page.goto("/admin/login");
  await page.getByLabel("Username").fill(admin().username);
  await page.getByLabel("Password").fill(password);
  await pressSignIn(page);
}

export const pressSignIn = (page: Page) => press(page, page.getByRole("button", { name: /sign in/i }));

/** Presses a button like a person: scroll to it, wait until the page rests, press. The page scrolls smoothly, and click() and tap() press while it still moves. */
export async function press(page: Page, button: Locator) {
  await expect(button).toBeEnabled({ timeout: 20_000 });
  await button.scrollIntoViewIfNeeded();
  let box = (await button.boundingBox())!;
  for (let last = NaN; last !== box.y; box = (await button.boundingBox())!) {
    last = box.y;
    await page.waitForTimeout(200);
  }
  const at = [box.x + box.width / 2, box.y + box.height / 2] as const;
  if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches)) await page.touchscreen.tap(...at);
  else await page.mouse.click(...at);
}

export function sql(command: string) {
  execFileSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "d1", "execute", "DB", "--local", "--yes", "--persist-to", `.wrangler/${STATE}`, "--command", command],
    { cwd: fileURLToPath(new URL("..", import.meta.url)), stdio: "ignore" });
}

/** Collects console errors and failed requests. The one product video known to be missing is not counted. */
export function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  page.on("console", (m) => {
    const from = m.location().url;
    // Turnstile's own frame logs about browser features it probes
    if (/Image corrupt or truncated|download failed .*status=2152398850/.test(m.text())) return; // Firefox says this when a page is left while a photo or font is still loading (the number means cancelled)
    if (m.type() === "error" && !from.includes("challenges.cloudflare.com")) problems.push(`console: ${m.text()} ${from}`);
  });
  return problems;
}

export async function noOverflow(page: Page) {
  const extra = await page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth <= w && document.body.scrollWidth <= w) return [];
    return [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > w + 1).slice(0, 5).map((e) => e.outerHTML.slice(0, 160));
  });
  expect(extra, "wider than the screen").toEqual([]);
}

export async function accessible(page: Page) {
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))));
  const { violations } = await new AxeBuilder({ page }).options({ preload: false }) // axe would otherwise download the fonts itself, which the page policy rightly blocks
   .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).exclude("[data-testid=turnstile]").analyze();
  expect(violations.map((v) => `${v.id} (${v.impact}) x${v.nodes.length}: ${v.nodes.slice(0, 4).map((n) => `${n.target.join(" ")} ${(n.any[0]?.message ?? "").slice(0, 110)}`).join(" | ")}`)).toEqual([]);
}

/** A phone's size, touch input and user agent. Firefox cannot emulate the mobile page mode. */
export function phone(name: string) {
  const { defaultBrowserType: _, isMobile, ...use } = devices[name];
  return process.env.KK_BROWSER === "firefox" ? use : { ...use, isMobile };
}
