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
    expect(get.headers.get("cache-control")).toContain("immutable");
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

  it("does not expose keys outside uploads/", async () => {
    await env.MEDIA.put("private/backup.txt", "secret");
    for (const p of ["/media/private/backup.txt", "/media/uploads/none.png", "/media/uploads%2F..%2Fprivate%2Fbackup.txt"]) {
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
