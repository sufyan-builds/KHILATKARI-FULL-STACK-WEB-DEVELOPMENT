import { beforeEach, describe, expect, it } from "vitest";
import snapshot from "../seed/public-snapshot.json";
import { convert, parseExport } from "../scripts/atlas-convert.mjs";
import { body, call, env, login, reset } from "./helpers";

const id = (n: number) => String(n).padStart(24, "0");
const date = (s: string) => ({ $date: s });
const cat = { _id: { $oid: id(1) }, name: "Kamdani", slug: "kamdani", coverImage: "/images/a.jpg", imagePosition: { zoom: 1.2, posX: { $numberDouble: "40.0" }, posY: 0 }, featuredOnHomepage: true, homepageOrder: { $numberInt: "2" }, createdAt: date("2026-09-01T10:00:00.123Z"), updatedAt: { $date: { $numberLong: "1788300000000" } } };
const prod = { _id: { $oid: id(2) }, slug: "owner-s-suit", name: "Owner's \"Suit\" خلعت", category: "Kamdani", price: 95000, priceDisplayMode: "price_on_request", sizes: ["S", "M"], images: ["/uploads/old.jpg", "https://res.cloudinary.com/x/image/upload/v1/a.jpg"], featured: true, available: false, createdAt: date("2026-09-02T10:00:00Z"), updatedAt: date("2026-09-02T10:00:00Z") };
const appt = { _id: { $oid: id(3) }, customerName: "Made Up", phone: "0300-1234567", email: null, city: "Lahore", preferredDate: "2026-10-01", preferredTime: "Morning", collection: "Kamdani", productId: id(2), message: "line one\nline two; DROP TABLE x;--", status: "confirmed", adminNotes: "note", createdAt: date("2026-09-03T10:00:00Z"), updatedAt: date("2026-09-03T10:00:00Z") };
const home = { _id: { $oid: id(4) }, key: "homepage_main", heroSlides: [{ id: "h", imageUrl: "/images/h.jpg", title: "Imported" }], updatedAt: date("2026-09-04T10:00:00Z") };

const lines = (...docs: unknown[]) => parseExport(docs.map((d) => JSON.stringify(d)).join("\n"));
const input = (over: Record<string, unknown[]> = {}) => ({
  categories: lines(...(over.categories ?? [cat])), products: lines(...(over.products ?? [prod])),
  appointments: lines(...(over.appointments ?? [appt])), homepage: lines(...(over.homepage ?? [home])),
});
async function load(sql: string) {
  await env.DB.batch(sql.split(/\n(?=INSERT INTO )/).filter((s) => s.trim()).map((s) => env.DB.prepare(s.trim().replace(/;$/, ""))));
}

describe("Atlas export to D1", () => {
  beforeEach(async () => { await reset(); await env.DB.prepare("DELETE FROM categories").run(); });

  it("keeps every field, hidden products, notes and dates", async () => {
    const r = convert(input());
    expect(r.blockers).toEqual([]);
    expect(r.warnings).toEqual([expect.stringContaining("/uploads/old.jpg")]);
    expect(r.counts).toEqual({ categories: 1, products: 1, product_media: 2, appointments: 1, homepage_content: 1 });
    await load(r.sql);
    const s = await login();
    const p = (await body(await call(`/api/admin/products/${id(2)}`, { session: s }))).data;
    expect(p).toMatchObject({ name: prod.name, price: 95000, sizes: ["S", "M"], images: prod.images, available: false, category: "Kamdani", createdAt: "2026-09-02T10:00:00.000Z" });
    const a = (await body(await call("/api/admin/appointments", { session: s }))).data.appointments[0];
    expect(a).toMatchObject({ id: id(3), message: appt.message, status: "confirmed", adminNotes: "note", productId: id(2) });
    const c = (await body(await call("/api/categories"))).data[0];
    expect(c).toMatchObject({ imagePosition: { zoom: 1.2, posX: 40, posY: 0 }, homepageOrder: 2, updatedAt: new Date(1788300000000).toISOString() });
    expect((await body(await call("/api/homepage"))).data.heroSlides[0].title).toBe("Imported");
  });

  it("loses no product when its category is gone, and no booking when its product is gone", async () => {
    const r = convert(input({ products: [{ ...prod, category: "Old Line" }], appointments: [{ ...appt, productId: id(9) }] }));
    expect([r.blockers.length, r.warnings.length]).toEqual([0, 3]);
    await load(r.sql);
    expect(await env.DB.prepare("SELECT is_active FROM categories WHERE name = 'Old Line'").first("is_active")).toBe(0);
    expect(await env.DB.prepare("SELECT product_id FROM appointments").first("product_id")).toBeNull();
  });

  it("stops on rows it cannot represent, without printing customer details", () => {
    const r = convert(input({
      products: [prod, { ...prod, _id: { $oid: id(5) } }, { ...prod, _id: { $oid: id(6) }, slug: "z", price: "cheap" }],
      appointments: [{ ...appt, city: "Karachi", createdAt: undefined }],
    }));
    expect(r.blockers).toEqual([
      expect.stringContaining("duplicate product slug"), expect.stringContaining("price is not a number"),
      `appointment ${id(3)}: unknown city`, `appointment ${id(3)}: missing or unreadable date`,
    ]);
    expect([...r.blockers, ...r.warnings].join()).not.toContain("Made Up");
  });

  it("accepts the real shape of the site's content (public snapshot)", async () => {
    const doc = ({ id: _id, ...rest }: any) => ({ _id, ...rest });
    const r = convert({
      categories: snapshot.categories.map(doc), products: snapshot.products.map(doc), appointments: [],
      homepage: [{ _id: "h", key: "homepage_main", ...snapshot.homepage }],
    });
    expect(r.blockers).toEqual([]);
    await load(r.sql);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM media_issues").first("n")).toBe(1); // the broken video stays on record
    const { updatedAt, ...home2 } = (await body(await call("/api/homepage"))).data;
    const { updatedAt: _u, ...want } = snapshot.homepage as any;
    expect(home2).toMatchObject(want);
  });

  it("reads --jsonArray files and byte order marks", () => {
    expect(parseExport("\uFEFF" + JSON.stringify([cat]))[0]).toMatchObject({ _id: id(1), homepageOrder: 2 });
    expect(parseExport("  \n")).toEqual([]);
  });
});

describe("price on request", () => {
  beforeEach(async () => { await reset(); });
  it("never sends the stored price to visitors, and still shows it to the admin", async () => {
    const s = await login();
    await call("/api/admin/products", { method: "POST", session: s, json: { name: "Secret Price", price: 95000, priceDisplayMode: "price_on_request", images: ["/images/a.jpg"], category: "Kamdani" } });
    expect((await body(await call("/api/products"))).data.products[0].price).toBeNull();
    expect((await body(await call("/api/products/secret-price"))).data.price).toBeNull();
    expect((await body(await call("/api/admin/products", { session: s }))).data.products[0].price).toBe(95000);
    expect(await (await call("/products/secret-price")).text()).not.toContain("95000");
  });
});

describe("main photo preload", () => {
  it("names the product photo in the page head", async () => {
    await reset();
    const s = await login();
    await call("/api/admin/products", { method: "POST", session: s, json: { name: "Lead", images: ["/media/uploads/2026-12/x.jpg"], category: "Kamdani" } });
    expect(await (await call("/products/lead")).text()).toMatch(/<link rel="preload" as="image" fetchpriority="high" href="\/media\/uploads\/2026-12\/x\.jpg\?w=\d+" imagesrcset="/);
    expect(await (await call("/collections")).text()).not.toContain('fetchpriority="high"');
  });
});
