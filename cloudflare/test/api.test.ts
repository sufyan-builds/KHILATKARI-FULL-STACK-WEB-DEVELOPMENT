import { beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { ORIGIN, type Session, body, booking, call, env, login, reset } from "./helpers";

let s: Session;
beforeEach(async () => { await reset(); s = await login(); });

const make = async (json: Record<string, unknown>) => {
  const r = await call("/api/admin/products", { method: "POST", session: s, json });
  expect(r.status).toBe(201);
  return (await body(r)).data;
};

describe("products", () => {
  it("create, read publicly, edit, hide, delete", async () => {
    const p = await make({
      name: "Ivory Suit", category: "Kamdani", images: ["https://res.cloudinary.com/x/image/upload/v1/a.jpg", "/media/uploads/b.jpg"],
      videos: ["https://res.cloudinary.com/x/video/upload/v1/c.mp4"], sizes: ["S", "M"], featured: true,
    });
    expect(p).toMatchObject({ slug: "ivory-suit", category: "Kamdani", price: null, priceDisplayMode: "price_on_request", featured: true, available: true });

    const pub = (await body(await call("/api/products/ivory-suit"))).data;
    expect(pub.images).toEqual(["https://res.cloudinary.com/x/image/upload/v1/a.jpg", "/media/uploads/b.jpg"]);
    expect(pub.videos).toHaveLength(1);

    const upd = await call(`/api/admin/products/${p.id}`, { method: "PUT", session: s, json: { price: 45000, priceDisplayMode: "fixed_price", images: ["/media/uploads/b.jpg"], category: "chikankari" } });
    expect((await body(upd)).data).toMatchObject({ price: 45000, category: "Chikankari", images: ["/media/uploads/b.jpg"], sizes: ["S", "M"], name: "Ivory Suit" });

    await call(`/api/admin/products/${p.id}`, { method: "PUT", session: s, json: { available: false } });
    expect((await body(await call("/api/products"))).data.total).toBe(0);
    expect((await body(await call("/api/admin/products", { session: s }))).data.total).toBe(1);

    expect((await call(`/api/admin/products/${p.id}`, { method: "DELETE", session: s })).status).toBe(200);
    expect((await call(`/api/admin/products/${p.id}`, { method: "DELETE", session: s })).status).toBe(404);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM product_media").first("n")).toBe(0);
  });

  it("makes duplicate slugs unique", async () => {
    await make({ name: "Same Name" });
    expect((await make({ name: "Same Name" })).slug).toBe("same-name-1");
  });

  it("filters, searches literally and paginates", async () => {
    await make({ name: "Red Saree", category: "Kamdani", color: "Red", featured: true });
    await make({ name: "Blue 100% Silk", category: "Chikankari" });
    await make({ name: "Green Shawl", category: "Gota & Mukesh" });
    const names = async (q: string) => (await body(await call("/api/products?" + q))).data.products.map((p: any) => p.name);
    expect(await names("category=kamdani")).toEqual(["Red Saree"]);
    expect(await names("category=" + encodeURIComponent("Gota & Mukesh"))).toEqual(["Green Shawl"]);
    expect(await names("search=saree")).toEqual(["Red Saree"]);
    expect(await names("search=" + encodeURIComponent("100%"))).toEqual(["Blue 100% Silk"]);
    expect(await names("search=" + encodeURIComponent("%"))).toEqual(["Blue 100% Silk"]);
    expect(await names("search=" + encodeURIComponent("' OR 1=1 --"))).toEqual([]);
    expect(await names("featured=true")).toEqual(["Red Saree"]);
    const page = (await body(await call("/api/products?limit=2&page=2"))).data;
    expect([page.products.length, page.total, page.pages]).toEqual([1, 3, 2]);
    expect((await call("/api/products?limit=0")).status).toBe(422);
    expect((await call("/api/products?limit=101")).status).toBe(422);
  });

  it.each([
    [{ name: "x" }, 422], [{ name: "Valid", category: "Nope" }, 400], [{ name: "Valid", price: -1 }, 422],
    [{ name: "Valid", images: ["javascript:alert(1)"] }, 422], [{ name: "Valid", images: ["java\nscript:alert(1)"] }, 422],
    [{ name: "Valid", images: ["data:text/html,x"] }, 422], [{ name: "Valid", images: ["//evil.example/x.jpg"] }, 422],
  ])("rejects invalid input %j", async (json, status) => {
    expect((await call("/api/admin/products", { method: "POST", session: s, json })).status).toBe(status);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM products").first("n")).toBe(0);
  });
});

describe("categories", () => {
  it("creates, renames (products and bookings follow), blocks deletion while in use, reassigns, deletes", async () => {
    const c = (await body(await call("/api/admin/categories", { method: "POST", session: s, json: { name: "Bridal Wear", featuredOnHomepage: true, homepageOrder: 1, displayOrder: 9 } }))).data;
    expect(c).toMatchObject({ slug: "bridal-wear", productCount: 0, isActive: true, imagePosition: { zoom: 1, posX: 50, posY: 0 } });
    expect((await call("/api/admin/categories", { method: "POST", session: s, json: { name: "BRIDAL wear" } })).status).toBe(400);
    await make({ name: "Lehenga", category: "Bridal Wear" });
    expect((await call("/api/appointments", { method: "POST", json: { ...booking, collection: "Bridal Wear" } })).status).toBe(201);

    await call(`/api/admin/categories/${c.id}`, { method: "PUT", session: s, json: { name: "Bridal Couture" } });
    expect((await body(await call("/api/products/lehenga"))).data.category).toBe("Bridal Couture");
    expect((await body(await call("/api/admin/appointments", { session: s }))).data.appointments[0].collection).toBe("Bridal Couture");

    const del = await call(`/api/admin/categories/${c.id}`, { method: "DELETE", session: s });
    expect(del.status).toBe(400);
    expect((await body(del)).message).toContain("1 product(s)");
    const re = await call("/api/admin/categories/reassign", { method: "POST", session: s, json: { sourceCategoryName: "Bridal Couture", targetCategoryName: "Kamdani" } });
    expect((await body(re)).data.reassignedCount).toBe(1);
    expect((await call(`/api/admin/categories/${c.id}`, { method: "DELETE", session: s })).status).toBe(200);
  });

  it("hides inactive categories from the public lists and orders the homepage list", async () => {
    const put = (id: string, json: unknown) => call(`/api/admin/categories/${id}`, { method: "PUT", session: s, json });
    await put("c1", { isActive: false, featuredOnHomepage: true });
    await put("c2", { featuredOnHomepage: true, homepageOrder: 2 });
    await put("c3", { featuredOnHomepage: true, homepageOrder: 1 });
    const names = async (p: string) => (await body(await call(p))).data.map((c: any) => c.name);
    expect(await names("/api/categories")).toEqual(["Kamdani", "Gota & Mukesh"]);
    expect(await names("/api/categories/homepage")).toEqual(["Gota & Mukesh", "Kamdani"]);
  });

  it("the database itself refuses to orphan products", async () => {
    await make({ name: "Anchor", category: "Kamdani" });
    await expect(env.DB.prepare("DELETE FROM categories WHERE id = 'c2'").run()).rejects.toThrow(/FOREIGN KEY/);
  });
});

describe("appointments", () => {
  it("books, lists, filters, updates status and notes, and feeds the dashboard", async () => {
    const p = await make({ name: "Wanted Piece", category: "Kamdani" });
    const r = await call("/api/appointments", { method: "POST", json: { ...booking, productId: p.id, interestedPiece: p.name } });
    expect(r.status).toBe(201);
    const a = (await body(r)).data;
    expect(a).toMatchObject({ status: "pending", productId: p.id, email: null, adminNotes: "" });

    const patch = await call(`/api/admin/appointments/${a.id}/status`, { method: "PATCH", session: s, json: { status: "confirmed", adminNotes: "Called" } });
    expect((await body(patch)).data).toMatchObject({ status: "confirmed", adminNotes: "Called" });
    const keep = await call(`/api/admin/appointments/${a.id}`, { method: "PUT", session: s, json: { status: "completed" } });
    expect((await body(keep)).data.adminNotes).toBe("Called"); // omitting notes does not erase them
    expect((await call(`/api/admin/appointments/${a.id}/status`, { method: "PATCH", session: s, json: { status: "bogus" } })).status).toBe(422);

    const count = async (q: string) => (await body(await call("/api/admin/appointments?" + q, { session: s }))).data.total;
    expect([await count("status=completed"), await count("status=pending"), await count("city=Lahore&date=2027-01-15")]).toEqual([1, 0, 1]);
    expect((await body(await call("/api/admin/stats", { session: s }))).data).toMatchObject({
      totalProducts: 1, totalAppointments: 1, completedAppointments: 1, pendingAppointments: 0, cityBreakdown: { Lahore: 1 },
    });

    await call(`/api/admin/products/${p.id}`, { method: "DELETE", session: s });
    expect((await body(await call(`/api/admin/appointments/${a.id}`, { session: s }))).data).toMatchObject({ productId: null, interestedPiece: "Wanted Piece" });
  });

  it("keeps the booking when the product id is unknown", async () => {
    const r = await call("/api/appointments", { method: "POST", json: { ...booking, productId: "deleted-product" } });
    expect([r.status, (await body(r)).data.productId]).toEqual([201, null]);
  });

  it.each([{ phone: "abcdefghijk" }, { city: "Karachi" }, { preferredDate: "2027-02-30" }, { customerName: "A" }, { email: "nope" }, { message: "x".repeat(1001) }])(
    "rejects %j", async (bad) => {
      expect((await call("/api/appointments", { method: "POST", json: { ...booking, ...bad } })).status).toBe(422);
    });

  it("limits bookings to 3 a minute per IP", async () => {
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await call("/api/appointments", { method: "POST", ip: "198.51.100.7", json: booking })).status);
    expect(codes).toEqual([201, 201, 201, 429]);
  });
});

describe("homepage content", () => {
  it("serves defaults, merges edits, clears fields, detects conflicts and resets", async () => {
    const first = (await body(await call("/api/homepage"))).data;
    expect(first.heroSlides[0].title).toBe("Private Luxury Traditional Wear");
    const put = (json: unknown) => call("/api/admin/homepage", { method: "PUT", session: s, json });
    const saved = (await body(await put({ collectionsPage: { heading: "New Heading" }, galleryStrip: [{ imageUrl: "/media/uploads/a.jpg" }] }))).data;
    expect(saved.collectionsPage).toMatchObject({ label: "Private Lookbook", heading: "New Heading" });
    expect((await body(await call("/api/homepage"))).data.galleryStrip).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 5));
    expect((await put({ galleryStrip: [], expectedUpdatedAt: saved.updatedAt })).status).toBe(200);
    expect((await put({ galleryStrip: [], expectedUpdatedAt: saved.updatedAt })).status).toBe(409);
    expect((await put({ statementSection: { button1Link: "javascript:alert(1)" } })).status).toBe(422);
    await call("/api/admin/homepage/reset", { method: "POST", session: s });
    expect((await body(await call("/api/homepage"))).data.collectionsPage.heading).toBe("The Collection");
  });
});

describe("errors", () => {
  it("uses clean 4xx answers", async () => {
    expect((await call("/api/nope")).status).toBe(404);
    expect((await call("/api/products", { method: "POST" })).status).toBe(405);
    expect((await call("/api/products/%E0%A4%A")).status).toBe(400);
    expect((await call("/api/appointments", { method: "POST", body: "{bad", headers: { "content-type": "application/json" } })).status).toBe(400);
    expect((await call("/api/appointments", { method: "POST", body: "x", headers: { "content-type": "text/plain" } })).status).toBe(415);
    for (const p of ["/docs", "/openapi.json", "/redoc"]) expect((await call(p)).status).toBe(404);
  });

  it("hides internal details and logs no customer data when the database fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { ...env, DB: { prepare() { throw new Error("secret table name"); }, batch() { throw new Error("secret table name"); } } as any };
    const r = await worker.fetch(new Request(ORIGIN + "/api/products"), broken);
    expect(r.status).toBe(500);
    expect(await r.text()).not.toContain("secret");
    const b = await worker.fetch(new Request(ORIGIN + "/api/appointments", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(booking) }), broken);
    expect(b.status).toBe(500);
    expect(JSON.stringify(log.mock.calls)).not.toContain(booking.phone);
    log.mockRestore();
  });

  it("sets security and cache headers", async () => {
    const pub = await call("/api/products");
    expect(pub.headers.get("cache-control")).toContain("max-age=30");
    expect(pub.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await call("/api/admin/products", { session: s })).headers.get("cache-control")).toBe("no-store");
  });
});
