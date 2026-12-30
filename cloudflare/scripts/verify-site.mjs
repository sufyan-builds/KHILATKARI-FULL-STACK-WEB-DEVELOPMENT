// Health check for a running site, local or live. Uses no login and changes nothing.
// Usage: node scripts/verify-site.mjs https://khilatkari.your-subdomain.workers.dev
const base = (process.argv[2] ?? "").replace(/\/$/, "");
if (!/^https?:\/\/[^/]+$/.test(base)) { console.error("Give the site address, for example: npm run prod:verify -- https://khilatkari.your-subdomain.workers.dev"); process.exit(2); }
const live = base.startsWith("https://");
let failed = 0;
const check = (name, pass, info = "") => { if (!pass) failed++; console.log(`${pass ? "PASS" : "FAIL"}  ${name} ${pass ? "" : info}`); };
const get = (path, init) => fetch(base + path, { redirect: "manual", ...init });
const json = async (r) => { try { return await r.json(); } catch { return {}; } };

for (const [path, status] of [["/", 200], ["/collections", 200], ["/about", 200], ["/contact", 200], ["/appointments", 200], ["/admin/login", 200],
  ["/api/health", 200], ["/sitemap.xml", 200], ["/robots.txt", 200], ["/favicon.ico", 200], ["/images/logo.jpg", 200], ["/no-such-page", 404], ["/api/no-such-thing", 404]]) {
  const r = await get(path);
  await r.arrayBuffer();
  check(`${path} answers ${status}`, r.status === status, `got ${r.status}`);
}
const home = await get("/");
const html = await home.text();
check("pages carry the security headers", ["content-security-policy", "x-frame-options", "x-content-type-options"].every((h) => home.headers.has(h)));
if (live) check("browsers are told to use https only", home.headers.has("strict-transport-security"));
check("canonical address is this site (SITE_URL is right)", html.includes(`<link rel="canonical" href="${base}/"`), "check SITE_URL");
const script = /src="(\/assets\/[^"]+)"/.exec(html)?.[1];
check("the app file loads", !!script && (await get(script)).status === 200);

const products = (await json(await get("/api/products"))).data?.products ?? [];
const categories = (await json(await get("/api/categories"))).data ?? [];
check("the database has the catalogue", products.length > 0 && categories.length > 0, "were the migrations and the seed run?");
console.log(`      ${products.length} products, ${categories.length} categories`);
check("no hidden price is sent", products.every((p) => p.priceDisplayMode === "fixed_price" || p.price === null));
if (products[0]) check("a product page opens", (await get(`/products/${encodeURIComponent(products[0].slug)}`)).status === 200);

check("admin data is closed to strangers", (await get("/api/admin/stats")).status === 401 && (await get("/api/admin/appointments")).status === 401);
check("a stranger cannot upload", (await get("/api/admin/upload?name=a.jpg", { method: "POST", body: "x" })).status === 401);
const key = (await json(await get("/api/config"))).data?.turnstileSiteKey;
check("Turnstile site key is published", !!key, "TURNSTILE_SITE_KEY or TURNSTILE_SECRET is missing");
if (live) check("Turnstile key is not a test key", !/^[123]x0/.test(key ?? ""), key);
const post = (body) => get("/api/admin/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const bare = await post({ username: "health-check", password: "not-a-real-password" });
check("sign-in without the security check is refused", bare.status === 400, `got ${bare.status}. 503 means the Turnstile secret is missing, 401 means the check is off`);
if (live) {
  const forged = await post({ username: "health-check", password: "not-a-real-password", turnstileToken: "forged" });
  check("a forged security check is refused", forged.status === 400, `got ${forged.status}`);
  const plain = await fetch(base.replace("https:", "http:") + "/", { redirect: "manual" });
  check("http is redirected to https", plain.status >= 300 && plain.status < 400 && (plain.headers.get("location") ?? "").startsWith("https:"), `got ${plain.status}`);
}
console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED. Still to do by hand: sign in, upload a photo, send one test booking.");
process.exitCode = failed ? 1 : 0;
