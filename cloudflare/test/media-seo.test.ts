import { beforeEach, describe, expect, it, vi } from "vitest";
import appSource from "../../frontend/src/App.tsx?raw";
import seedSql from "../seed/seed.sql?raw";
import snapshot from "../seed/public-snapshot.json";
import { PUBLIC_ROUTES } from "../../frontend/src/data/routeMeta";
import worker from "../src/index";
import { ADMIN_ROUTE } from "../src/seo";
import { ORIGIN, type Session, body, call, env, login, reset } from "./helpers";

let s: Session;
beforeEach(async () => { await reset(); s = await login(); });

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(200).fill(7)]);
const MP4 = Uint8Array.from([0, 0, 0, 24, ...new TextEncoder().encode("ftypisom"), ...Array(988).fill(9)]);

const upload = (name: string, bytes: Uint8Array, type: string) =>
  call(`/api/admin/upload?name=${encodeURIComponent(name)}`, {
    method: "POST", session: s, body: bytes, headers: { "content-type": type, "content-length": String(bytes.byteLength) },
  });

describe("media in R2", () => {
  it("uploads, records, serves and links an image to a product", async () => {
    const r = await upload("../../My Photo (1).PNG", PNG, "text/html");
    expect(r.status).toBe(201);
    const [url] = (await body(r)).data.urls;
    expect(url).toMatch(/^\/media\/uploads\/\d{4}-\d{2}\/my-photo-1-[0-9a-f]{16}\.png$/);
    expect(await env.DB.prepare("SELECT content_type, size_bytes, uploaded_by FROM media_assets").first()).toEqual({ content_type: "image/png", size_bytes: 208, uploaded_by: "a1" });

    const get = await call(url);
    expect(get.status).toBe(200);
    expect(get.headers.get("content-type")).toBe("image/png"); // not the text/html the client claimed
    expect(new Uint8Array(await get.arrayBuffer())).toEqual(PNG);
    expect((await call(url, { headers: { "if-none-match": get.headers.get("etag")! } })).status).toBe(304);
    const head = await call(url, { method: "HEAD" });
    expect([head.status, head.headers.get("content-length")]).toEqual([200, "208"]);

    const p = await call("/api/admin/products", { method: "POST", session: s, json: { name: "With Upload", images: [url] } });
    expect((await body(p)).data.images).toEqual([url]);
  });

  it("supports byte ranges for video", async () => {
    const [url] = (await body(await upload("clip.mp4", MP4, "video/mp4"))).data.urls;
    const mid = await call(url, { headers: { range: "bytes=4-7" } });
    expect([mid.status, mid.headers.get("content-range"), await mid.text()]).toEqual([206, "bytes 4-7/1000", "ftyp"]);
    const tail = await call(url, { headers: { range: "bytes=-10" } });
    expect([tail.status, tail.headers.get("content-range")]).toEqual([206, "bytes 990-999/1000"]);
    await tail.arrayBuffer();
  });

  it.each([
    ["evil.svg", PNG], ["evil.html", PNG], ["noextension", PNG], ["fake.png", new TextEncoder().encode("<script>alert(1)</script>")],
    ["fake.mp4", PNG], ["empty.png", new Uint8Array()],
  ])("rejects %s and stores nothing", async (name, bytes) => {
    const before = (await env.MEDIA.list()).objects.length;
    expect((await upload(name, bytes, "image/png")).status).toBe(400);
    expect((await env.MEDIA.list()).objects.length).toBe(before);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM media_assets").first("n")).toBe(0);
  });

  it("rejects oversized images", async () => {
    const big = new Uint8Array(15 * 1024 * 1024 + 1);
    big.set(PNG);
    expect((await upload("big.png", big, "image/png")).status).toBe(413);
  });

  it("removes the object again if the database write fails", async () => {
    const before = (await env.MEDIA.list()).objects.length;
    vi.spyOn(console, "error").mockImplementation(() => {});
    await env.DB.prepare("ALTER TABLE media_assets RENAME TO media_assets_x").run();
    try {
      expect((await upload("ok.png", PNG, "image/png")).status).toBe(500);
    } finally {
      await env.DB.prepare("ALTER TABLE media_assets_x RENAME TO media_assets").run();
      vi.restoreAllMocks();
    }
    expect((await env.MEDIA.list()).objects.length).toBe(before);
  });

  const sendCopy = (key: string, size: string, bytes: Uint8Array) =>
    call(`/api/admin/upload/variant?of=${encodeURIComponent(key)}&size=${size}`, { method: "POST", session: s, body: bytes, headers: { "content-length": String(bytes.byteLength) } });
  const webp = (fill: number) => Uint8Array.from([...new TextEncoder().encode("RIFF"), 0, 0, 0, 0, ...new TextEncoder().encode("WEBP"), ...Array(50).fill(fill)]);

  it("serves resized copies, falls back safely and keeps the original private", async () => {
    const [url] = (await body(await upload("a.png", PNG, "image/png"))).data.urls;
    const key = url.replace("/media/", "");
    const bytes = async (r: Response) => new Uint8Array(await r.arrayBuffer());
    expect((await call(url)).headers.get("cache-control")).toBe("public, max-age=300"); // copies may still be on their way
    expect((await Promise.all([sendCopy(key, "w480", webp(1)), sendCopy(key, "max", webp(2))])).map((r) => r.status)).toEqual([201, 201]);
    const small = await call(url + "?w=480");
    expect([small.headers.get("content-type"), small.headers.get("cache-control")]).toEqual(["image/webp", "public, max-age=31536000, immutable"]);
    expect(await bytes(small)).toEqual(webp(1));
    expect(await bytes(await call(url + "?w=960"))).toEqual(webp(2)); // no such copy: the largest one
    expect(await bytes(await call(url))).toEqual(webp(2));
    expect((await call(url + "?original=1")).status).toBe(403);
    const original = await call(url + "?original=1", { session: s });
    expect([await bytes(original), original.headers.get("cache-control")]).toEqual([PNG, "private, no-store"]);
    expect(JSON.parse((await env.DB.prepare("SELECT variants FROM media_assets").first("variants")) as string).sort()).toEqual(["max", "w480"]);
    expect((await sendCopy(key, "w481", webp(1))).status).toBe(400);
    expect((await sendCopy(key, "w960", PNG)).status).toBe(400);
    expect((await sendCopy("uploads/unknown.png", "w960", webp(1))).status).toBe(404);
  });

  it("only bins unused files after the grace period, and can restore them", async () => {
    const [used] = (await body(await upload("used.png", PNG, "image/png"))).data.urls;
    const [cover] = (await body(await upload("cover.png", PNG, "image/png"))).data.urls;
    const [page] = (await body(await upload("page.png", PNG, "image/png"))).data.urls;
    const [spare] = (await body(await upload("spare.png", PNG, "image/png"))).data.urls;
    await call("/api/admin/products", { method: "POST", session: s, json: { name: "Uses it", images: [used] } });
    await call("/api/admin/categories/c1", { method: "PUT", session: s, json: { coverImage: cover } });
    await call("/api/admin/homepage", { method: "PUT", session: s, json: { galleryStrip: [{ imageUrl: page }] } });
    const files = async () => (await body(await call("/api/admin/media", { session: s }))).data.files as any[];
    const act = (id: string, what: string, method = "POST") => call(`/api/admin/media/${id}${what}`, { method, session: s });
    let list = await files();
    const of = (url: string) => list.find((f) => f.url === url);
    expect([of(used).usedIn, of(cover).usedIn, of(page).usedIn, of(spare).usedIn]).toEqual([["Product: Uses it"], ["Category: Chikankari"], ["Website pages"], []]);
    expect((await act(of(spare).id, "/trash")).status).toBe(409); // uploaded a moment ago
    await env.DB.prepare("UPDATE media_assets SET created_at = '2026-01-01T00:00:00.000Z'").run();
    for (const u of [used, cover, page]) expect((await act(of(u).id, "/trash")).status).toBe(409);
    expect((await act(of(spare).id, "/trash")).status).toBe(200);
    expect((await call(spare)).status).toBe(200); // the bin is reversible: nothing is deleted
    expect((await body(await act(of(spare).id, "/restore"))).data.trashedAt).toBeNull();
  });

  it("deletes permanently only when enabled, 30 days binned and still unused", async () => {
    const [url] = (await body(await upload("old.png", PNG, "image/png"))).data.urls;
    await sendCopy(url.replace("/media/", ""), "max", webp(3));
    const id = (await env.DB.prepare("SELECT id FROM media_assets").first("id")) as string;
    const purge = (enabled: string) => worker.fetch(new Request(`${ORIGIN}/api/admin/media/${id}`, { method: "DELETE", headers: { cookie: s.cookie, "x-csrf-token": s.csrf } }), { ...env, MEDIA_PURGE_ENABLED: enabled });
    const trashedAt = (iso: string | null) => env.DB.prepare("UPDATE media_assets SET trashed_at = ?").bind(iso).run();
    await trashedAt("2026-01-01T00:00:00.000Z");
    expect((await purge("false")).status).toBe(403);
    await trashedAt(new Date().toISOString());
    expect((await purge("true")).status).toBe(409);
    await trashedAt("2026-01-01T00:00:00.000Z");
    await call("/api/admin/categories/c1", { method: "PUT", session: s, json: { coverImage: url } });
    expect((await purge("true")).status).toBe(409); // used again since it was binned
    await call("/api/admin/categories/c1", { method: "PUT", session: s, json: { coverImage: "https://res.cloudinary.com/x/image/upload/v1/a.jpg" } });
    const others = (await env.MEDIA.list()).objects.length;
    expect((await purge("true")).status).toBe(200);
    expect((await env.MEDIA.list()).objects.length).toBe(others - 2);
    expect((await call(url)).status).toBe(404);
  });

  it("does not expose keys outside uploads/", async () => {
    await env.MEDIA.put("private/backup.txt", "secret");
    for (const p of ["/media/private/backup.txt", "/media/variants/uploads/x/max", "/media/uploads/none.png", "/media/uploads%2F..%2Fprivate%2Fbackup.txt"]) {
      expect((await call(p)).status).toBe(404);
    }
  });
});

describe("pages and SEO", () => {
  const html = async (path: string) => { const r = await call(path); return { r, text: await r.text() }; };

  it("gives every public route its own title, description and canonical URL", async () => {
    const titles = new Set<string>();
    for (const [path, meta] of Object.entries(PUBLIC_ROUTES)) {
      const { r, text } = await html(path);
      expect(r.status).toBe(200);
      expect(text).toContain(`<link rel="canonical" href="${ORIGIN}${path}"`);
      expect(r.headers.get("x-robots-tag")).toBeNull();
      expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      titles.add(/<title>(.*?)<\/title>/.exec(text)![1]);
      expect(meta.description.length).toBeLessThanOrEqual(200);
    }
    expect(titles.size).toBe(Object.keys(PUBLIC_ROUTES).length);
  });

  it("describes a product, escapes its text and invents no price", async () => {
    await call("/api/admin/products", { method: "POST", session: s, json: { name: `Saree </script><img src=x>"`, slug: "tricky", description: "Line one\nline two", images: ["/media/uploads/a.jpg"] } });
    const { r, text } = await html("/products/tricky");
    expect(r.status).toBe(200);
    // Quoted attribute values are inert text; nothing may appear as markup outside them.
    expect(text.replace(/content="[^"]*"/g, "")).not.toContain("<img");
    const ld = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/.exec(text)![1]);
    expect(ld).toMatchObject({ "@type": "Product", name: `Saree </script><img src=x>"`, image: [`${ORIGIN}/media/uploads/a.jpg`] });
    expect(ld.offers).toBeUndefined();
  });

  it("answers 404 + noindex for unknown pages and products, noindex for admin", async () => {
    for (const p of ["/nope", "/products/nope", "/admin/nope", "/products"]) {
      const { r } = await html(p);
      expect([p, r.status, r.headers.get("x-robots-tag")]).toEqual([p, 404, "noindex, nofollow"]);
    }
    const { r } = await html("/admin/login");
    expect([r.status, r.headers.get("x-robots-tag"), r.headers.get("cache-control")]).toEqual([200, "noindex, nofollow", "no-store"]);
    expect((await call("/missing.png")).status).toBe(404);
  });

  it("removes trailing slashes without allowing an off-site redirect", async () => {
    expect((await call("/about/")).headers.get("location")).toBe("/about");
    const r = await worker.fetch(new Request(ORIGIN + "//evil.example/"), env);
    expect(r.headers.get("location")).toBe("/evil.example");
  });

  it("builds the sitemap from the database", async () => {
    await call("/api/admin/products", { method: "POST", session: s, json: { name: "Visible" } });
    await call("/api/admin/products", { method: "POST", session: s, json: { name: "Hidden", available: false } });
    const xml = await (await call("/sitemap.xml")).text();
    expect(xml).toContain(`${ORIGIN}/products/visible`);
    expect(xml).not.toContain("hidden");
    expect(await (await call("/robots.txt")).text()).toContain(`${ORIGIN}/sitemap.xml`);
  });

  it("knows the same routes as the React app", () => {
    const paths = [...appSource.matchAll(/path="([^"*]+)"/g)].map((m) => m[1]);
    expect(paths.length).toBeGreaterThan(10);
    for (const p of paths) {
      const full = p.startsWith("/") ? p : `/admin/${p}`;
      const known = !!PUBLIC_ROUTES[full] || full === "/products/:slug" || ADMIN_ROUTE.test(full.replace(":id", "abc"));
      expect([full, known]).toEqual([full, true]);
    }
  });
});

describe("seed import", () => {
  it("reproduces the captured public API responses exactly", async () => {
    await env.DB.batch(["categories"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
    const statements = seedSql.split(/;\r?\n(?=INSERT|$)/).map((x) => x.replace(/^--.*\r?\n/, "").trim()).filter(Boolean);
    await env.DB.batch(statements.map((x) => env.DB.prepare(x)));

    const drop = ({ createdAt, updatedAt, ...rest }: any) => rest; // timestamp format is normalised on import
    const list = (await body(await call("/api/products"))).data;
    const byId = (a: any, b: any) => a.id.localeCompare(b.id);
    expect(list.products.map(drop).sort(byId)).toEqual((snapshot as any).products.map(drop).sort(byId));
    expect((await body(await call("/api/categories"))).data.map(drop)).toEqual((snapshot as any).categories.map(drop));
    expect((await body(await call("/api/categories/homepage"))).data.map(drop)).toEqual((snapshot as any).homepageCategories.map(drop));
    expect((await body(await call("/api/homepage"))).data).toMatchObject((snapshot as any).homepage);
    // The broken video reference is preserved and recorded, not dropped.
    const issue = await env.DB.prepare("SELECT url, status FROM media_issues").first<any>();
    expect(issue.status).toBe("unresolved");
    expect(list.products.flatMap((p: any) => p.videos)).toContain(issue.url);
  });
});
