// The security check on both forms when it is late, missing, blocked, expired or refused. Cloudflare's script is replaced by
// a stand-in, so each case can be staged. The real script and test keys are used by all other test files.
import { type Page, expect, test } from "@playwright/test";
import { admin, sql } from "./helpers";

const FORMS = [
  { name: "booking", path: "/appointments", api: "/api/appointments", button: "#submit-appointment", sent: "Appointment Request Received",
    async fill(page: Page) {
      await page.getByLabel(/^Full Name/).fill("Test Visitor");
      await page.getByLabel(/WhatsApp \/ Phone/).fill("0300-1234567");
      await page.locator("input[type=date]").fill("2027-03-15");
    },
    kept: (page: Page) => expect(page.getByLabel(/^Full Name/)).toHaveValue("Test Visitor") },
  { name: "login", path: "/admin/login", api: "/api/admin/auth/login", button: "button[type=submit]", sent: "Dashboard",
    async fill(page: Page) {
      await page.getByLabel("Username").fill(admin().username);
      await page.getByLabel("Password").fill(admin().password);
    },
    kept: (page: Page) => expect(page.getByLabel("Username")).toHaveValue(admin().username) },
];

const SCRIPT = "https://challenges.cloudflare.com/**";
const STUB = `window.checks = { made: 0, resets: 0, removed: 0 };
window.turnstile = {
  render(el, options) { checks.made++; checks.on = options; el.textContent = "stand-in"; return "w" + checks.made; },
  reset() { checks.resets++; }, remove() { checks.removed++; },
};`;
const standIn = (page: Page) => page.route(SCRIPT, (r) => r.fulfill({ contentType: "text/javascript", body: STUB }));
/** What Cloudflare's widget would do: hand over a token, or report that it expired or failed. */
const widget = (page: Page, event: string, value?: string) => page.evaluate(([e, v]) => (window as any).checks.on[e!](v), [event, value]);
const rendered = (page: Page) => page.waitForFunction(() => (window as any).checks?.made > 0);
const ready = (page: Page, token = "token-1") => rendered(page).then(() => widget(page, "callback", token));
/** Stands in for the server and keeps the tokens it was sent. */
async function server(page: Page, api: string, answers: { status: number; message: string }[]) {
  const tokens: unknown[] = [];
  await page.route(`**${api}`, (r) => {
    tokens.push(r.request().postDataJSON().turnstileToken);
    const a = answers.shift()!;
    return r.fulfill({ status: a.status, json: { success: false, message: a.message } });
  });
  return tokens;
}

for (const form of FORMS) {
  test.describe(form.name, () => {
    const button = (page: Page) => page.locator(form.button);
    test.beforeAll(() => sql("DELETE FROM rate_limits")); // the tests before this may have used up the bookings of this minute

    test("without a token the button stays off, and the server refuses too", async ({ page }) => {
      await standIn(page);
      let sent = 0;
      page.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith(form.api)) sent++; });
      await page.goto(form.path);
      await form.fill(page);
      await rendered(page);
      await expect(button(page)).toBeDisabled();
      await page.locator("form input").first().press("Enter");
      await page.locator("form").evaluate((f: HTMLFormElement) => f.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))); // past the button
      await page.waitForTimeout(500);
      expect(sent).toBe(0);
      const json = form.name === "login" ? admin()
        : { customerName: "Test Visitor", phone: "03001234567", city: "Lahore", preferredDate: "2027-03-15", preferredTime: "Morning", collection: "Chikankari" };
      const r = await page.request.post(form.api, { data: json });
      expect([r.status(), (await r.json()).message]).toEqual([400, "Please complete the security check and try again."]);
    });

    test("a valid token sends the form", async ({ page }) => {
      await standIn(page);
      await page.goto(form.path);
      await form.fill(page);
      await ready(page);
      await button(page).click();
      await expect(page.getByRole("heading", { name: form.sent })).toBeVisible();
    });

    test("a refused or used token is dropped, and the next one is sent", async ({ page }) => {
      await standIn(page);
      const tokens = await server(page, form.api, [
        { status: 400, message: "The security check did not pass. Please try again." },
        { status: 400, message: "The security check has expired. Please try again." },
        { status: 503, message: "The security check is unavailable right now. Please try again, or message us on WhatsApp." },
      ]);
      await page.goto(form.path);
      await form.fill(page);
      await rendered(page);
      for (const [i, text] of ["did not pass", "has expired", "is unavailable right now"].entries()) {
        await widget(page, "callback", `token-${i}`);
        await button(page).click();
        await expect(page.getByText(text)).toBeVisible();
        await expect(button(page)).toBeDisabled();
        expect(await page.evaluate(() => (window as any).checks.resets)).toBe(i + 1);
      }
      expect(tokens).toEqual(["token-0", "token-1", "token-2"]);
      await form.kept(page);
    });

    test("an expired token turns the button off until there is a new one", async ({ page }) => {
      await standIn(page);
      const tokens = await server(page, form.api, [{ status: 429, message: "Too many requests." }]);
      await page.goto(form.path);
      await form.fill(page);
      await ready(page, "old");
      await expect(button(page)).toBeEnabled();
      for (const event of ["expired-callback", "timeout-callback", "error-callback"]) {
        await widget(page, event);
        await expect(button(page)).toBeDisabled();
        await widget(page, "callback", `after-${event}`);
        await expect(button(page)).toBeEnabled();
        await expect(page.getByRole("alert")).toHaveCount(0);
      }
      await button(page).click();
      await expect.poll(() => tokens).toEqual(["after-error-callback"]);
    });

    test("a short failure of the settings request is repaired without the visitor", async ({ page }) => {
      await standIn(page);
      let asked = 0;
      await page.route("**/api/config", (r) => (++asked === 1 ? r.abort() : r.continue()));
      await page.goto(form.path);
      await expect(page.getByText("Loading the security check")).toBeVisible();
      await expect(button(page)).toBeDisabled();
      await ready(page);
      await expect(button(page)).toBeEnabled();
      expect(asked).toBe(2);
    });

    for (const [name, url, answer] of [
      ["settings cannot be loaded", "**/api/config", { status: 500, json: { success: false } }],
      ["key is missing on the server", "**/api/config", { json: { success: true, data: { turnstileSiteKey: null, turnstileRequired: true } } }],
      ["script is blocked", SCRIPT, null],
    ] as const) {
      test(`when the ${name}, the button stays off and "Try again" works without a reload`, async ({ page }) => {
        await standIn(page);
        await page.route(url, (r) => (answer ? r.fulfill(answer as any) : r.abort()));
        await page.goto(form.path);
        await form.fill(page);
        await expect(button(page)).toBeDisabled();
        await expect(page.getByRole("alert")).toContainText("security check could not load", { timeout: 20_000 });
        await expect(button(page)).toBeDisabled();
        await page.unroute(url);
        if (!answer) await standIn(page);
        await page.getByRole("button", { name: "Try again" }).click();
        await expect(page.getByRole("alert")).toHaveCount(0);
        await ready(page);
        await expect(button(page)).toBeEnabled();
        await form.kept(page);
      });
    }
  });
}

test("a script that never answers ends in the same message, not in endless loading", async ({ page }) => {
  await page.route(SCRIPT, () => {}); // no answer at all, so the browser's "load" event may never come either
  await page.goto("/appointments", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("alert")).toContainText("security check could not load", { timeout: 40_000 });
  await expect(page.locator("#submit-appointment")).toBeDisabled();
});
