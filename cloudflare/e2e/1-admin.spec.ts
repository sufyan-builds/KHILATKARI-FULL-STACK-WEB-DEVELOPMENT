import { type Page, expect, test } from "@playwright/test";
import { PHOTO, PORT, admin, press, pressSignIn, signIn, sql, watch } from "./helpers";

// One admin session through every editing workflow, in order, on the test database.
test.describe.configure({ mode: "serial" });

let page: Page;
let problems: string[];
const toast = (text: string | RegExp) => expect(page.getByRole("status").getByText(text).last()).toBeVisible();
const json = async (path: string) => (await page.request.get(path)).json();
const pieces = async (): Promise<any[]> => (await json("/api/products?limit=100")).data.products;
const row = (name: string) => page.getByRole("row").filter({ hasText: name });


test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  problems = watch(page);
});
test.afterAll(() => page.close());

test("a wrong password is refused with a clear message, the right one opens the dashboard", async () => {
  await page.goto("/admin/products");
  await expect(page).toHaveURL(/\/admin\/login/);
  await page.getByLabel("Username").fill(admin().username);
  await page.getByLabel("Password").fill("not the password");
  await pressSignIn(page);
  await expect(page.getByRole("alert")).toContainText("Invalid username or password");
  await page.getByLabel("Password").fill(admin().password);
  await pressSignIn(page);
  await expect(page.getByRole("heading", { level: 1, name: "Products" })).toBeVisible(); // back to the page asked for
  problems.length = 0; // the refused sign-in and session check are logged by the browser as 401
});

test("products: create with an uploaded photo", async () => {
  await page.getByRole("link", { name: "Add a piece" }).first().click();
  await page.getByLabel("Piece Name").fill("Test Ivory Suit");
  await expect(page.getByLabel(/^Slug/)).toHaveValue("test-ivory-suit");
  await page.getByRole("button", { name: /create piece/i }).click();
  await expect(page.getByRole("alert")).toContainText("at least one product image");
  await page.getByLabel(/^Category/).selectOption("Chikankari");
  await page.getByLabel("Pricing Mode").selectOption("fixed_price");
  await page.getByLabel(/^Price \(PKR\)/).fill("85000");
  await page.getByLabel("Fabric").fill("Pure chiffon");
  await page.locator('input[type=file][accept*="image"][multiple]').setInputFiles(PHOTO);
  await expect(page.getByText("(1 attached)").first()).toBeVisible({ timeout: 30_000 });
  await page.getByLabel(/Feature on Homepage/).check();
  await page.getByRole("button", { name: /create piece/i }).click();
  await toast(/saved/);
  await expect(row("Test Ivory Suit")).toContainText("85,000");

  const p = (await pieces()).find((x) => x.slug === "test-ivory-suit");
  expect(p.images[0]).toMatch(/^\/media\/uploads\//);
  const small = await page.request.get(`${p.images[0]}?w=480`);
  const original = await page.request.get(`${p.images[0]}?original=1`);
  expect(small.headers()["content-type"]).toBe("image/webp");
  expect((await small.body()).length).toBeLessThan((await original.body()).length);
  await page.goto("/products/test-ivory-suit");
  await expect(page.locator(`img[srcset*="${p.images[0]}?w=960"]`)).toBeVisible();
});

test("products: edit every kind of field, clear text, order and remove media", async () => {
  await page.goto("/admin/products");
  await row("Test Ivory Suit").getByRole("link", { name: /^Edit/ }).click();
  await expect(page.getByLabel("Piece Name")).toHaveValue("Test Ivory Suit");
  await page.getByLabel("Fabric").fill("");
  await page.getByLabel("Colorway").fill("Ivory");
  await page.getByLabel(/Available Sizes/).fill("Small, Medium");
  await page.getByLabel("Pricing Mode").selectOption("price_on_request");
  await page.getByLabel(/^Availability/).selectOption("Reserved");
  await page.getByPlaceholder("https://example.com/photo.jpg").fill("/images/models/model-2.jpg");
  await page.getByRole("button", { name: "+ Add", exact: true }).click();
  await page.getByPlaceholder("https://example.com/video.mp4").fill("https://example.com/clip.mp4");
  await page.getByRole("button", { name: "+ Add Video" }).click();
  await page.getByRole("button", { name: /update piece|save/i }).click();
  await toast(/saved/);
  let p = (await pieces()).find((x) => x.slug === "test-ivory-suit");
  expect(p).toMatchObject({ color: "Ivory", sizes: ["Small", "Medium"], availability: "Reserved", videos: ["https://example.com/clip.mp4"] });
  expect(p.fabric || "").toBe("");
  expect(p.images).toHaveLength(2);
  expect(p.price).toBeNull(); // kept for the admin, never sent to visitors
});

test("products: feature, hide, search, delete", async () => {
  await page.goto("/admin/products");
  await row("Test Ivory Suit").getByRole("button", { name: /^Featured/ }).click();
  await toast(/removed from Featured/);
  expect((await pieces()).find((x) => x.slug === "test-ivory-suit").featured).toBe(false);

  await row("Test Ivory Suit").getByRole("link", { name: /^Edit/ }).click();
  await page.getByLabel(/Visible in Public/).uncheck();
  await page.getByRole("button", { name: /update piece|save/i }).click();
  await toast(/saved/);
  expect((await pieces()).some((x) => x.slug === "test-ivory-suit")).toBe(false);

  await page.getByLabel("Search pieces").fill("ivory suit");
  await expect(row("Test Ivory Suit")).toBeVisible();
  await expect(page.getByRole("row")).toHaveCount(await page.getByRole("columnheader").count() ? 2 : 1); // one match, and the header where there is one
  await page.getByRole("button", { name: "Delete Test Ivory Suit" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await expect(row("Test Ivory Suit")).toBeVisible();
  await page.getByRole("button", { name: "Delete Test Ivory Suit" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await toast(/deleted/);
  await expect(row("Test Ivory Suit")).toHaveCount(0);
});

test("categories: create, edit, order, homepage, hide, move products, delete", async () => {
  await page.goto("/admin/categories");
  await page.getByRole("button", { name: "Add a category" }).click();
  await page.getByLabel(/^Category Name/).fill("Test Velvet");
  await page.getByLabel("Full Catalog Description").fill("Winter velvet");
  await page.locator('[role=dialog] input[type=file]').setInputFiles(PHOTO);
  await toast(/uploaded/);
  await page.getByRole("button", { name: "Create Category" }).click();
  await toast(/created/);

  await page.getByRole("button", { name: "Edit Test Velvet" }).click();
  await page.getByLabel("Full Catalog Description").fill("");
  await page.getByRole("button", { name: "Zoom In" }).click();
  await page.getByRole("button", { name: "Update Category" }).click();
  await toast(/updated/);
  const get = async () => (await json("/api/admin/categories")).data.find((c: any) => c.name === "Test Velvet");
  expect((await get()).description || "").toBe("");
  expect((await get()).imagePosition.zoom).toBe(1.1);

  const before = (await json("/api/admin/categories")).data.map((c: any) => c.name);
  const listed = page.waitForResponse((r) => r.request().method() === "GET" && r.url().endsWith("/api/admin/categories"));
  await page.getByRole("button", { name: "Move Test Velvet up" }).click();
  await listed; // the page loads the list again after a move; a click during that moment is lost
  await expect(page.getByRole("button", { name: "Move Test Velvet up" })).toBeVisible();
  await expect.poll(async () => (await json("/api/admin/categories")).data.map((c: any) => c.name).indexOf("Test Velvet")).toBe(before.indexOf("Test Velvet") - 1);

  await page.getByRole("button", { name: /^Test Velvet on the homepage/ }).click();
  await toast(/added to/);
  expect((await json("/api/categories/homepage")).data.some((c: any) => c.name === "Test Velvet")).toBe(true);
  await page.getByRole("button", { name: /^Test Velvet on the website/ }).click();
  await toast(/Hidden/);
  expect((await json("/api/categories")).data.some((c: any) => c.name === "Test Velvet")).toBe(false);
  await page.getByRole("button", { name: /^Test Velvet on the website/ }).click();
  await toast(/Active/);

  // a category with products cannot be deleted until they are moved
  await page.goto("/admin/products/new");
  await page.getByLabel("Piece Name").fill("Velvet Shawl");
  await page.getByLabel(/^Category/).selectOption("Test Velvet");
  await page.getByRole("button", { name: "+ #1", exact: true }).click();
  await page.getByRole("button", { name: /create piece/i }).click();
  await toast(/saved/);
  await page.goto("/admin/categories");
  await page.getByRole("button", { name: "Delete Test Velvet" }).click();
  await expect(page.getByText(/cannot be deleted while products belong/)).toBeVisible();
  await page.getByLabel("Move products to").selectOption("Traditional Wear");
  await page.getByRole("button", { name: "Reassign All Products" }).click();
  await toast(/Reassigned 1/);
  await page.getByRole("button", { name: "Confirm Permanent Delete" }).click();
  await toast(/deleted/);
  expect((await pieces()).find((x) => x.name === "Velvet Shawl").category).toBe("Traditional Wear");
});

test("website content: every tab, photo upload, save conflict, restore", async () => {
  await page.goto("/admin/visuals");
  const save = page.getByRole("button", { name: "Save changes" });
  const everythingSaved = async () => {
    await toast(/saved successfully/);
    await expect(save).toBeEnabled();
    await expect(page.getByText("You have changes that are not saved yet.")).toHaveCount(0);
  };
  await page.getByLabel("Headline", { exact: true }).fill("Test headline");
  await expect(page.getByText("You have changes that are not saved yet.")).toBeVisible();
  await page.getByRole("button", { name: /Add Slide/ }).click();
  await page.getByRole("button", { name: /Remove Slide/ }).click();
  await save.click();
  await everythingSaved();
  await expect(page.getByText("You have changes that are not saved yet.")).toHaveCount(0);

  await page.getByRole("button", { name: /^Experience Spotlight/ }).click();
  await page.locator('input[type=file][accept*="image"]').first().setInputFiles(PHOTO);
  await toast(/uploaded and saved/);
  expect((await json("/api/homepage")).data.experienceImage.imageUrl).toMatch(/^\/media\/uploads\//);

  await page.getByRole("button", { name: /^Lookbook Strip/ }).click();
  await page.getByLabel("Zoom", { exact: true }).fill("1.5");
  await page.getByRole("button", { name: /^Statement CTA/ }).click();
  await page.getByLabel(/headline/i).first().fill("Test statement");
  await page.getByRole("button", { name: /^About Page/ }).click();
  await page.locator("textarea").first().fill("Test about text");
  await page.getByRole("button", { name: /^Collections Page/ }).click();
  await page.getByLabel(/heading/i).first().fill("Test collection heading");
  await save.click();
  await everythingSaved();
  const saved = (await json("/api/homepage")).data;
  expect(JSON.stringify(saved)).toContain("Test headline");
  expect(JSON.stringify(saved.statementSection)).toContain("Test statement");
  expect(JSON.stringify(saved.aboutPage)).toContain("Test about text");
  expect(saved.collectionsPage.heading).toBe("Test collection heading");
  expect(saved.galleryStrip[0].zoom).toBe(1.5);
  await page.goto("/collections");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Test collection heading");

  // someone else saves while this page is open
  await page.goto("/admin/visuals");
  await expect(page.getByLabel("Headline", { exact: true })).toHaveValue("Test headline");
  const { csrfToken } = (await json("/api/admin/auth/me")).data;
  const other = await page.request.put("/api/admin/homepage", { data: { ...saved, expectedUpdatedAt: saved.updatedAt }, headers: { "x-csrf-token": csrfToken, origin: `http://127.0.0.1:${PORT}` } });
  expect(other.status()).toBe(200);
  await page.getByLabel("Headline", { exact: true }).fill("Would overwrite");
  await save.click();
  await toast(/Another change was saved recently/);
  expect(JSON.stringify((await json("/api/homepage")).data)).not.toContain("Would overwrite");
  problems = problems.filter((p) => !p.includes("409"));

  await page.getByRole("button", { name: "Restore originals" }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "Restore originals" }).click();
  await toast(/restored to original/);
  expect(JSON.stringify((await json("/api/homepage")).data)).not.toContain("Test headline");
});

test("appointments: a visitor books with the security check, the admin handles it", async () => {
  await page.goto("/appointments");
  await page.getByLabel(/^Full Name/).fill("Test Visitor");
  await page.getByLabel(/WhatsApp \/ Phone/).fill("0300-1234567");
  await page.getByLabel(/Email/).fill("visitor@example.com");
  await page.getByLabel(/City/).selectOption("Peshawar");
  await page.locator("input[type=date]").fill("2027-03-15");
  await expect(page.locator("#submit-appointment")).toBeEnabled({ timeout: 20_000 }); // Turnstile test key has answered
  await press(page, page.locator("#submit-appointment"));
  await expect(page.getByRole("heading", { name: /request/i }).first()).toBeVisible();
  await expect(page.locator("#submit-appointment")).toHaveCount(0);

  await page.goto("/admin");
  await expect(page.getByText("request waiting for a reply")).toBeVisible();
  await page.getByRole("link", { name: /request waiting for a reply/ }).click();
  await expect(page.getByLabel("Status", { exact: true })).toHaveValue("pending");
  await page.getByLabel("Status of Test Visitor").selectOption("contacted");
  await toast(/marked contacted/);
  await expect(page.getByRole("link", { name: "Message Test Visitor on WhatsApp" })).toHaveAttribute("href", /wa\.me\/923001234567/);
  await page.getByRole("button", { name: /Test Visitor/ }).first().click();
  await page.getByLabel("Private notes").fill("Prefers ivory");
  await page.getByRole("button", { name: "Save notes" }).click();
  await toast(/Notes saved/);
  await page.reload(); // the filter still says pending, so it is gone from this list
  await expect(page.getByText("No appointments match")).toBeVisible();
  await page.getByLabel("Status", { exact: true }).selectOption("contacted");
  await page.getByLabel("City").selectOption("Peshawar");
  await page.getByLabel("Preferred date").fill("2027-03-15");
  await page.getByRole("button", { name: /Test Visitor/ }).first().click();
  await expect(page.getByLabel("Private notes")).toHaveValue("Prefers ivory");
  await page.getByLabel("Status of Test Visitor").selectOption("completed");
  await toast(/marked completed/);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.getByLabel(/^Search/).fill("no such person");
  await expect(page.getByText("No appointments match")).toBeVisible();
});

test("media library: unused files can go to the bin and come back, used and new files cannot", async () => {
  await page.goto("/admin/media");
  await expect(page.getByText("Not used").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Move to bin" })).toHaveCount(0); // all uploaded today
  sql("UPDATE media_assets SET created_at = '2026-01-01T00:00:00.000Z'");
  await page.reload();
  await page.getByRole("button", { name: "Move to bin" }).first().click();
  await toast(/Moved to the bin/);
  await page.getByRole("button", { name: /^Bin/ }).click();
  await expect(page.getByRole("button", { name: "Delete forever" })).toHaveCount(0); // switched off
  await page.getByRole("button", { name: "Restore" }).click();
  await toast(/restored/);
  await expect(page.getByText("The bin is empty.")).toBeVisible();
  await page.getByRole("button", { name: "Check storage" }).click();
  await expect(page.getByText(/of 7 GB used, smaller copies included\. Every file is in place\./)).toBeVisible();
  sql("DELETE FROM media_objects WHERE r2_key LIKE 'variants/%/max'"); // as if a count got lost
  await page.getByRole("button", { name: "Check storage" }).click();
  await expect(page.getByText(/Not counted correctly: [1-9]/)).toBeVisible();
  await page.getByRole("button", { name: "Repair the list" }).click();
  await toast(/list repaired/);
  await expect(page.getByRole("button", { name: "Repair the list" })).toHaveCount(0);
});

test("a damaged photo is refused before anything is stored", async () => {
  await page.goto("/admin/products/new");
  await page.locator('input[type=file][accept*="image"][multiple]').setInputFiles({ name: "broken.jpg", mimeType: "image/jpeg", buffer: Buffer.from("not a photo") });
  await expect(page.getByText(/not an image this browser can open/)).toBeVisible();
});

test("account: change the password, sign out, sign in with the new one", async () => {
  const NEW = "four plain english words";
  await page.goto("/admin/account");
  await page.getByLabel("Current password").fill(admin().password);
  await page.getByLabel("New password", { exact: true }).fill(NEW);
  await page.getByLabel("New password again").fill("different words here");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByRole("alert")).toContainText("do not match");
  await page.getByLabel("New password again").fill(NEW);
  await page.getByRole("button", { name: "Change password" }).click();
  await toast(/Password changed/);
  if (await page.getByRole("button", { name: "Open menu" }).isVisible()) await page.getByRole("button", { name: "Open menu" }).click(); // phones
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/admin\/login/);
  await signIn(page, NEW);
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  // put it back for the next file
  await page.goto("/admin/account");
  await page.getByLabel("Current password").fill(NEW);
  await page.getByLabel("New password", { exact: true }).fill(admin().password);
  await page.getByLabel("New password again").fill(admin().password);
  await page.getByRole("button", { name: "Change password" }).click();
  await toast(/Password changed/);
});

test("nothing went wrong in the browser console along the way", () => {
  // the example.com clip and the signed-out session check are expected
  expect(problems.filter((p) => !/example\.com|\/auth\/me/.test(p))).toEqual([]);
});
