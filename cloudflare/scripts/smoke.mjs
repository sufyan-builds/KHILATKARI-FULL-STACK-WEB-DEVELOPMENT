// End-to-end smoke test against a RUNNING local Worker (`npm run dev`). Uses only localhost.
// Usage: node scripts/smoke.mjs        Creates one product, one image and one booking; the product is removed again.
import { readFileSync } from "node:fs";
const BASE = "http://localhost:8787";
// Accepted only by Cloudflare's published test secret, which is what .dev.vars.example contains
const TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
const creds = JSON.parse(readFileSync(new URL("../.local-admin.json", import.meta.url), "utf8"));
let failed = 0;
const check = (name, pass, info = "") => { if (!pass) failed++; console.log(`${pass ? "PASS" : "FAIL"}  ${name} ${info}`); };
let cookie = "", csrf = "";
const call = (path, method = "GET", json) => fetch(BASE + path, {
  method, redirect: "manual", body: json ? JSON.stringify(json) : undefined,
  headers: { ...(json ? { "content-type": "application/json" } : {}), cookie, "x-csrf-token": csrf },
});

for (const [p, status] of [["/", 200], ["/collections", 200], ["/about", 200], ["/contact", 200], ["/appointments", 200],
  ["/products/original-pure-chiffon-saree-adorned-with-gold-mukesh", 200], ["/products/nope", 404], ["/nope", 404],
  ["/admin/login", 200], ["/sitemap.xml", 200], ["/robots.txt", 200], ["/favicon.ico", 200], ["/images/logo.jpg", 200], ["/docs", 404]]) {
  const r = await call(p);
  await r.arrayBuffer();
  check(`GET ${p}`, r.status === status, String(r.status));
}
const home = await (await call("/")).text();
const asset = /src="(\/assets\/[^"]+)"/.exec(home)[1];
const a = await call(asset);
check("hashed asset is cached immutably", a.headers.get("cache-control")?.includes("immutable"), a.headers.get("cache-control"));

const list = (await (await call("/api/products")).json()).data;
check("D1 returns the seeded products", list.total >= 2, `total=${list.total}`);
check("admin API is closed without a session", (await call("/api/admin/stats")).status === 401);

const login = await call("/api/admin/auth/login", "POST", { ...creds, turnstileToken: TOKEN });
check("login", login.status === 200, String(login.status));
cookie = login.headers.get("set-cookie").split(";")[0];
csrf = (await login.json()).data.csrfToken;

const upload = (name, bytes) => fetch(`${BASE}/api/admin/upload?name=${encodeURIComponent(name)}`, {
  method: "POST", body: bytes, headers: { cookie, "x-csrf-token": csrf, "content-type": "application/octet-stream" },
});
const up = await upload("Smoke Photo.jpg", readFileSync(new URL("../../frontend/public/images/models/model-1.jpg", import.meta.url)));
const url = (await up.json()).data?.urls?.[0];
check("upload a real JPEG to local R2", up.status === 201, url);
const img = await fetch(BASE + url);
check("read it back from R2", img.status === 200 && img.headers.get("content-type") === "image/jpeg", `${(await img.arrayBuffer()).byteLength} bytes`);

const video = new Uint8Array(45 * 1024 * 1024);
video.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
const vup = await upload("large.mp4", video);
check("upload a 45 MB file", vup.status === 201, String(vup.status));

const made = await call("/api/admin/products", "POST", { name: "Smoke Test Piece", category: "Kamdani", images: [url], price: 95000 });
const p = (await made.json()).data;
check("create product with that image", made.status === 201, p?.slug);
check("public page exists", (await call(`/products/${p.slug}`)).status === 200);
check("price on request is not sent to visitors", (await (await call(`/api/products/${p.slug}`)).json()).data.price === null);
check("delete it", (await call(`/api/admin/products/${p.id}`, "DELETE")).status === 200);
check("public page is gone", (await call(`/products/${p.slug}`)).status === 404);

const b = await call("/api/appointments", "POST", {
  customerName: "Smoke Test", phone: "03001234567", city: "Lahore", preferredDate: "2027-01-20", preferredTime: "Afternoon", collection: "Kamdani", turnstileToken: TOKEN,
});
check("book an appointment", b.status === 201, String(b.status));
check("logout", (await call("/api/admin/auth/logout", "POST")).status === 200);
check("old cookie is rejected", (await call("/api/admin/stats")).status === 401);
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exitCode = failed ? 1 : 0;
