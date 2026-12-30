import { existsSync } from "node:fs";
import { type Page, expect, test } from "@playwright/test";
import { ANDROIDS, DESKTOP, IPHONES, TABLETS } from "./devices";
import { PORT, signIn, watch } from "./helpers";

const PRODUCT = "/products/original-pure-chiffon-saree-adorned-with-gold-mukesh";
const PUBLIC = ["/", "/collections", PRODUCT, "/appointments", "/about", "/contact", "/admin/login"];
const ADMIN = ["/admin", "/admin/appointments", "/admin/products", "/admin/products/new", "/admin/categories", "/admin/visuals", "/admin/media", "/admin/account"];
const SHOTS = process.env.KK_SHOTS;
test.describe.configure({ mode: "parallel", timeout: 240_000 });

/** What a person would call broken layout, found by measuring the running page. */
async function inspect(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const vw = document.documentElement.clientWidth;
    const name = (e: Element) => `<${e.tagName.toLowerCase()}> "${(e.getAttribute("aria-label") || e.textContent || (e as HTMLImageElement).src || "").trim().replace(/\s+/g, " ").slice(0, 45)}"`;
    const seen = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden" && !e.closest(".sr-only,.skip-link,[data-testid=turnstile],[aria-hidden=true]"); };
    const scrolls = (e: Element): boolean => { for (let p: Element | null = e; p && p !== document.body; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowX) && p.scrollWidth > p.clientWidth) return true; return false; };
    if (document.documentElement.scrollWidth > vw + 1) out.push(`page is ${document.documentElement.scrollWidth}px wide in a ${vw}px window`);
    for (const e of document.querySelectorAll("a,button,input,select,textarea,h1,h2,h3,p,img,video,td,label")) {
      if (!seen(e)) continue;
      const r = e.getBoundingClientRect();
      if ((r.right > vw + 1 || r.left < -1) && (e.closest("table") || !scrolls(e)) && !e.closest("#hero")) out.push(`off screen: ${name(e)}`);
      const s = getComputedStyle(e);
      if (/^(A|BUTTON|H1|H2|H3)$/.test(e.tagName) && (e.scrollWidth > e.clientWidth + 2) && e.clientWidth > 0 && s.display !== "inline" && !/ellipsis/.test(s.textOverflow) && !e.querySelector("img,video,.truncate,[class*=translate],[class*=absolute]")) out.push(`text cut off: ${name(e)}`);
      if (e.textContent?.trim() && /^(P|A|BUTTON|LABEL|TD)$/.test(e.tagName) && parseFloat(s.fontSize) < 11) out.push(`text ${s.fontSize}: ${name(e)}`);
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && matchMedia("(pointer: coarse)").matches && !/range|checkbox|radio|file/.test((e as HTMLInputElement).type) && parseFloat(s.fontSize) < 16) out.push(`iPhone zooms in on ${s.fontSize} field: ${name(e)}`);
      if (e instanceof HTMLImageElement && e.complete && e.naturalWidth && s.objectFit === "fill" && Math.abs(r.width / r.height / (e.naturalWidth / e.naturalHeight) - 1) > 0.05) out.push(`stretched image: ${name(e)}`);
    }
    // buttons and links that a finger has to hit, except links inside running text
    if (matchMedia("(pointer: coarse)").matches) for (const e of document.querySelectorAll("button,a,select,input:not([type=file])")) {
      const r = e.getBoundingClientRect();
      if (seen(e) && !e.closest("p,dt") && (r.width < 24 || r.height < 24) && !/checkbox|range|radio/.test((e as HTMLInputElement).type ?? "")) out.push(`too small to tap (${Math.round(r.width)}x${Math.round(r.height)}): ${name(e)}`);
    }
    // controls of the same page that lie on top of each other
    const c = [...document.querySelectorAll("main button, main a, main input, main select, header a, header button")].filter((e) => seen(e) && getComputedStyle(e).position !== "absolute").map((e) => [e, e.getBoundingClientRect()] as const);
    c.forEach(([a, p], i) => c.slice(i + 1, i + 12).forEach(([b, q]) => {
      if (a.contains(b) || b.contains(a) || a.closest(".overflow-y-auto") !== b.closest(".overflow-y-auto") || a.closest(".absolute") || b.closest(".absolute")) return;
      if (Math.min(p.right, q.right) - Math.max(p.left, q.left) > 3 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 3) out.push(`overlap: ${name(a)} and ${name(b)}`);
    }));
    return [...new Set(out)].slice(0, 8);
  });
}

async function settle(page: Page) {
  await expect(page.locator("main .skeleton, main .animate-pulse")).toHaveCount(0, { timeout: 20_000 }); // the content has arrived
  await page.waitForLoadState("networkidle", { timeout: 1500 }).catch(() => {}); // Turnstile keeps a connection open
  await page.evaluate(async () => { // scroll through, so lazy photos load
    for (let y = 0; y < document.body.scrollHeight; y += innerHeight) { scrollTo({ top: y, behavior: "instant" }); await new Promise((r) => setTimeout(r, 40)); }
    scrollTo({ top: 0, behavior: "instant" });
  });
}

// Signed in once and shared, because the server allows five sign-ins a minute.
const STATE = `.wrangler/e2e-state-${PORT}.json`;
let state: string;
test.beforeAll(async ({ browser }, info) => {
  await new Promise((r) => setTimeout(r, info.workerIndex ? 9000 : 0)); // the first worker signs in for all
  const context = await browser.newContext({ baseURL: `http://127.0.0.1:${PORT}`, storageState: existsSync(STATE) ? STATE : undefined });
  const page = await context.newPage();
  await page.goto("/admin");
  const dashboard = page.getByRole("heading", { level: 1, name: "Dashboard" });
  if (!(await dashboard.waitFor({ timeout: 5000 }).then(() => true, () => false))) {
    await signIn(page);
    await expect(dashboard).toBeVisible();
    await context.storageState({ path: STATE });
  }
  await context.close();
  state = STATE;
});

for (const { name, use, group } of [...DESKTOP, ...ANDROIDS, ...IPHONES, ...TABLETS]) {
  test(`${group}: ${name}`, async ({ browser }) => {
    const failures: string[] = [];
    for (const [paths, storageState] of [[PUBLIC, undefined], [ADMIN, state]] as const) {
      const context = await browser.newContext({ ...use, storageState, baseURL: `http://127.0.0.1:${PORT}` });
      const page = await context.newPage();
      const problems = watch(page);
      page.on("response", (r) => { if (r.url().includes("127.0.0.1") && r.status() >= 400 && !r.url().includes("/auth/me")) problems.push(`${r.status()} ${r.url()}`); });
      page.on("requestfailed", (r) => { if (r.url().includes("127.0.0.1") && !r.failure()?.errorText.includes("ABORTED")) problems.push(`failed ${r.url()}`); });
      await page.addInitScript(() => {
        (window as any).__cls = 0;
        new PerformanceObserver((l) => { for (const e of l.getEntries() as any[]) if (!e.hadRecentInput) (window as any).__cls += e.value; }).observe({ type: "layout-shift", buffered: true });
      });
      for (const path of paths) {
        await page.goto(path);
        await expect(page.locator("h1")).toHaveCount(1);
        await settle(page);
        for (const f of await inspect(page)) failures.push(`${path}: ${f}`);
        const cls = await page.evaluate(() => (window as any).__cls as number);
        // on a window under 400px high (cover screens, small phones on their side) the first text swap of the homepage counts for more
        if (cls > (page.viewportSize()!.height < 400 ? 0.15 : 0.1)) failures.push(`${path}: layout shift ${cls.toFixed(2)}`);
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name.replace(/\W+/g, "-")}${path.replaceAll("/", "_").slice(0, 24)}.png` });
      }
      failures.push(...problems.filter((p) => !p.includes("/auth/me")));
      await context.close();
    }
    expect(failures.join("\n")).toBe("");
  });
}
