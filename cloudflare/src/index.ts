// KhilatKari Worker: JSON API (/api), media (/media), SEO documents and the React app shell.
import * as catalog from "./catalog";
import * as content from "./content";
import { type Env, HttpError, fail, isProduction, ok } from "./lib";
import { handleUpload, handleVariant, listMedia, purgeMedia, serveMedia, setTrashed, storageReport } from "./media";
import * as S from "./schemas";
import {
  type AdminSession, authenticate, changePassword, checkOrigin, clearCookie, createSession, destroySession, getSession, ipKey,
  publicConfig, rateLimit, requireAdmin, sessionCookie, verifyTurnstile,
} from "./security";
import { robots, servePage, sitemap } from "./seo";

export { PasswordHasher } from "./password";

interface Ctx {
  env: Env;
  req: Request;
  q: URLSearchParams;
  id: string;
  admin: AdminSession; // only meaningful on /api/admin routes, where the dispatcher has verified it
}
type Handler = (c: Ctx) => Promise<Response>;
type Route = [method: string, pattern: RegExp, handler: Handler];

function int(q: URLSearchParams, name: string, def: number, max: number): number {
  const raw = q.get(name);
  if (raw === null || raw === "") return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new HttpError(422, `${name} must be between 1 and ${max}`);
  return n;
}

function found<T>(value: T | null | false, what: string): T {
  if (!value) throw new HttpError(404, `${what} not found`);
  return value;
}

const PUBLIC: Route[] = [
  ["GET", /^\/api\/health$/, async ({ env }) => {
    await env.DB.prepare("SELECT 1").first();
    return ok(null, "KhilatKari API is running");
  }],
  ["GET", /^\/api\/config$/, async ({ env }) => ok(publicConfig(env))],
  ["GET", /^\/api\/homepage$/, async ({ env }) => ok(await content.getHomepage(env), "Homepage visual content retrieved")],
  ["GET", /^\/api\/categories$/, async ({ env }) => ok(await catalog.listCategories(env, "active"), "Categories retrieved successfully")],
  ["GET", /^\/api\/categories\/homepage$/, async ({ env }) => ok(await catalog.listCategories(env, "homepage"), "Homepage categories retrieved successfully")],
  ["GET", /^\/api\/categories\/([^/]+)$/, async ({ env, id }) => ok(found(await catalog.getCategory(env, id), "Category"), "Category retrieved successfully")],
  ["GET", /^\/api\/products$/, async ({ env, q }) => {
    const featured = q.get("featured");
    const list = await catalog.listProducts(env, {
      category: q.get("category") || undefined, search: q.get("search") || undefined,
      featured: featured === null || featured === "" ? undefined : featured === "true" || featured === "1",
      availableOnly: true, page: int(q, "page", 1, 10_000), limit: int(q, "limit", 24, 100),
    });
    return ok({ ...list, products: list.products.map(catalog.forPublic) }, "Products retrieved successfully");
  }],
  ["GET", /^\/api\/products\/collections$/, async ({ env }) => ok(await catalog.collectionsSummary(env), "Collections retrieved successfully")],
  ["GET", /^\/api\/products\/([^/]+)$/, async ({ env, id }) => ok(catalog.forPublic(found(await catalog.getProduct(env, "slug", id), "Product")), "Product retrieved successfully")],
  ["POST", /^\/api\/appointments$/, async ({ env, req }) => {
    checkOrigin(env, req);
    await rateLimit(env, ipKey("appointment", req), 3, 60);
    const data = await S.readBody(req, S.AppointmentCreate, 16 * 1024);
    await verifyTurnstile(env, req, data.turnstileToken, "booking");
    const a = await content.createAppointment(env, data);
    return ok(a, "Your appointment request has been received. We will contact you through WhatsApp to confirm the details.", 201);
  }],
  ["POST", /^\/api\/admin\/auth\/login$/, async ({ env, req }) => {
    checkOrigin(env, req);
    await rateLimit(env, ipKey("login", req), 5, 60);
    const data = await S.readBody(req, S.Login, 8 * 1024);
    await verifyTurnstile(env, req, data.turnstileToken, "login");
    // One limit for all addresses together: guessing from many addresses gains nothing, and hashing stays affordable.
    // It counts only attempts that passed the security check, so bots cannot use it to keep the owner out.
    await rateLimit(env, "login:all", 30, 60);
    const admin = await authenticate(env, data.username, data.password);
    if (!admin) return fail("Invalid username or password", 401);
    await destroySession(env, req); // signing in again replaces this browser's old session
    const s = await createSession(env, admin.id);
    return ok({ username: admin.username, csrfToken: s.csrf }, "Login successful", 200, {
      "Set-Cookie": sessionCookie(req, s.token, s.maxAgeSeconds),
    });
  }],
  ["GET", /^\/api\/admin\/auth\/me$/, async ({ env, req }) => {
    const s = await getSession(env, req);
    if (!s) throw new HttpError(401, "Not signed in");
    return ok({ username: s.username, csrfToken: s.csrfToken });
  }],
];

// Everything here runs only after requireAdmin() (session + Origin + CSRF) in the dispatcher,
// so a new admin route cannot be added without protection.
const ADMIN: Route[] = [
  ["POST", /^\/api\/admin\/auth\/logout$/, async ({ env, req }) => {
    await destroySession(env, req);
    return ok(null, "Signed out", 200, { "Set-Cookie": clearCookie(req) });
  }],
  ["POST", /^\/api\/admin\/auth\/password$/, async ({ env, req, admin }) => {
    await rateLimit(env, ipKey("password", req), 5, 60);
    const d = await S.readBody(req, S.PasswordChange, 8 * 1024);
    await changePassword(env, admin, d.currentPassword, d.newPassword);
    const s = await createSession(env, admin.adminId);
    return ok({ username: admin.username, csrfToken: s.csrf }, "Password changed. Other devices have been signed out.", 200, {
      "Set-Cookie": sessionCookie(req, s.token, s.maxAgeSeconds),
    });
  }],
  ["GET", /^\/api\/admin\/stats$/, async ({ env }) => ok(await content.stats(env))],

  ["GET", /^\/api\/admin\/products$/, async ({ env, q }) =>
    ok(await catalog.listProducts(env, { availableOnly: false, page: int(q, "page", 1, 10_000), limit: int(q, "limit", 20, 500) }))],
  ["GET", /^\/api\/admin\/products\/([^/]+)$/, async ({ env, id }) =>
    ok(found((await catalog.getProduct(env, "id", id)) ?? (await catalog.getProduct(env, "slug", id)), "Product"))],
  ["POST", /^\/api\/admin\/products$/, async ({ env, req }) =>
    ok(await catalog.createProduct(env, await S.readBody(req, S.ProductCreate)), "Product created successfully", 201)],
  ["PUT", /^\/api\/admin\/products\/([^/]+)$/, async ({ env, req, id }) =>
    ok(found(await catalog.updateProduct(env, id, await S.readBody(req, S.ProductUpdate)), "Product"), "Product updated successfully")],
  ["DELETE", /^\/api\/admin\/products\/([^/]+)$/, async ({ env, id }) => {
    found(await catalog.deleteProduct(env, id), "Product");
    return ok(null, "Product deleted successfully");
  }],

  ["GET", /^\/api\/admin\/categories$/, async ({ env }) => ok(await catalog.listCategories(env, "all"), "Categories retrieved successfully")],
  ["POST", /^\/api\/admin\/categories\/reassign$/, async ({ env, req }) => {
    const d = await S.readBody(req, S.Reassign);
    const n = await catalog.reassignProducts(env, d.sourceCategoryName, d.targetCategoryName);
    return ok({ reassignedCount: n }, `Successfully reassigned ${n} products from '${d.sourceCategoryName}' to '${d.targetCategoryName}'.`);
  }],
  ["POST", /^\/api\/admin\/categories$/, async ({ env, req }) =>
    ok(await catalog.createCategory(env, await S.readBody(req, S.CategoryCreate)), "Category created successfully", 201)],
  ["PUT", /^\/api\/admin\/categories\/([^/]+)$/, async ({ env, req, id }) =>
    ok(found(await catalog.updateCategory(env, id, await S.readBody(req, S.CategoryUpdate)), "Category"), "Category updated successfully")],
  ["DELETE", /^\/api\/admin\/categories\/([^/]+)$/, async ({ env, id }) => {
    found(await catalog.deleteCategory(env, id), "Category");
    return ok(null, "Category deleted successfully");
  }],

  ["GET", /^\/api\/admin\/appointments$/, async ({ env, q }) =>
    ok(await content.listAppointments(env, {
      status: q.get("status") || undefined, city: q.get("city") || undefined, date: q.get("date") || undefined,
      page: int(q, "page", 1, 10_000), limit: int(q, "limit", 20, 100),
    }))],
  ["GET", /^\/api\/admin\/appointments\/([^/]+)$/, async ({ env, id }) => ok(found(await content.getAppointment(env, id), "Appointment"))],
  ["PUT", /^\/api\/admin\/appointments\/([^/]+)$/, updateStatus],
  ["PATCH", /^\/api\/admin\/appointments\/([^/]+)\/status$/, updateStatus],

  ["GET", /^\/api\/admin\/homepage$/, async ({ env }) => ok(await content.getHomepage(env), "Homepage visual content loaded")],
  ["PUT", /^\/api\/admin\/homepage$/, async ({ env, req }) =>
    ok(await content.updateHomepage(env, await S.readBody(req, S.HomepageUpdate)), "Homepage visual settings saved successfully")],
  ["POST", /^\/api\/admin\/homepage\/reset$/, async ({ env }) =>
    ok(await content.resetHomepage(env), "Homepage visuals reset to original defaults")],

  // One file per request, sent as the raw body: POST /api/admin/upload?name=photo.jpg
  ["POST", /^\/api\/admin\/upload$/, async ({ env, req, q, admin }) =>
    ok({ urls: [await handleUpload(env, req, q.get("name") || "", admin.adminId)] }, "File uploaded successfully", 201)],
  // A smaller copy of an uploaded image, made by the browser: POST /api/admin/upload/variant?of=<key>&size=w480
  ["POST", /^\/api\/admin\/upload\/variant$/, async ({ env, req, q }) =>
    ok(await handleVariant(env, req, q.get("of") || "", q.get("size") || ""), "Image size saved", 201)],

  ["GET", /^\/api\/admin\/media$/, async ({ env }) => ok(await listMedia(env))],
  ["GET", /^\/api\/admin\/media\/check$/, async ({ env }) => ok(await storageReport(env))],
  ["POST", /^\/api\/admin\/media\/repair$/, async ({ env }) => ok(await storageReport(env, true), "Storage list repaired")],
  ["POST", /^\/api\/admin\/media\/([^/]+)\/trash$/, async ({ env, id }) => ok(await setTrashed(env, id, true), "Moved to the bin")],
  ["POST", /^\/api\/admin\/media\/([^/]+)\/restore$/, async ({ env, id }) => ok(await setTrashed(env, id, false), "Restored")],
  ["DELETE", /^\/api\/admin\/media\/([^/]+)$/, async ({ env, id }) => {
    await purgeMedia(env, id);
    return ok(null, "File permanently deleted");
  }],
];

async function updateStatus({ env, req, id }: Ctx) {
  const d = await S.readBody(req, S.StatusUpdate);
  return ok(found(await content.updateAppointment(env, id, d), "Appointment"), "Status updated successfully");
}

async function api(env: Env, req: Request, url: URL): Promise<Response> {
  const path = url.pathname.replace(/\/+$/, "");
  const run = async (routes: Route[], admin: AdminSession | null) => {
    let pathMatched = false;
    for (const [method, pattern, handler] of routes) {
      const m = pattern.exec(path);
      if (!m) continue;
      pathMatched = true;
      if (method !== req.method) continue;
      let id = "";
      try { id = decodeURIComponent(m[1] ?? ""); } catch { throw new HttpError(400, "Malformed URL"); }
      return handler({ env, req, q: url.searchParams, id, admin: admin as AdminSession });
    }
    return pathMatched ? "method" : null;
  };

  let result = await run(PUBLIC, null);
  if (!(result instanceof Response) && path.startsWith("/api/admin/")) {
    const admin = await requireAdmin(env, req); // before route lookup, so unauthenticated callers learn nothing
    const r = await run(ADMIN, admin);
    result = r ?? result;
  }
  if (result instanceof Response) return result;
  throw result === "method" ? new HttpError(405, "Method not allowed") : new HttpError(404, "Not Found");
}

function errorResponse(e: unknown, req: Request, path: string): Response {
  if (e instanceof HttpError) return fail(e.message, e.status, { data: e.data }, e.headers);
  const requestId = req.headers.get("cf-ray") || crypto.randomUUID();
  // Log method, path and error only: never bodies, cookies or customer details.
  console.error(JSON.stringify({ level: "error", requestId, method: req.method, path, message: e instanceof Error ? e.message : String(e) }));
  return fail("An internal server error occurred. Please try again later.", 500, { data: null, requestId });
}

/**
 * In production the site has exactly one address, SITE_URL. Plain http, and any other hostname that reaches this
 * Worker, is sent there. Cookies, canonical links and the Turnstile hostname check then always agree.
 */
function otherAddress(env: Env, req: Request, url: URL): Response | null {
  if (!isProduction(env)) return null;
  const home = new URL(env.SITE_URL).origin;
  if (url.origin === home) return null;
  if (req.method !== "GET" && req.method !== "HEAD") return fail("Please use " + home, 403);
  return new Response(null, { status: 308, headers: { Location: home + url.pathname + url.search } });
}

function withSecurityHeaders(res: Response, req: Request, path: string): Response {
  const out = new Response(res.body, res);
  const h = out.headers;
  h.set("X-Content-Type-Options", "nosniff");
  h.set("X-Frame-Options", "DENY");
  h.set("Referrer-Policy", "strict-origin-when-cross-origin");
  h.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (new URL(req.url).protocol === "https:") h.set("Strict-Transport-Security", "max-age=31536000");
  if (path.startsWith("/api/") && !h.has("Cache-Control")) {
    const cacheable = req.method === "GET" && res.status === 200 && /^\/api\/(homepage|categories|products)/.test(path);
    h.set("Cache-Control", cacheable ? "public, max-age=30, stale-while-revalidate=300" : "no-store");
  }
  return out;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    let res: Response;
    try {
      const elsewhere = otherAddress(env, req, url);
      if (elsewhere) {
        res = elsewhere;
      } else if (path === "/api" || path.startsWith("/api/")) {
        res = await api(env, req, url);
      } else if (req.method !== "GET" && req.method !== "HEAD") {
        res = fail("Method not allowed", 405);
      } else if (path.startsWith("/media/")) {
        let key: string;
        try { key = decodeURIComponent(path.slice("/media/".length)); } catch { throw new HttpError(400, "Malformed URL"); }
        res = await serveMedia(env, req, key, url.searchParams);
      } else if (path === "/sitemap.xml") {
        res = await sitemap(env);
      } else if (path === "/robots.txt") {
        res = robots(env);
      } else if (/\.[a-z0-9]{2,12}$/i.test(path) && !path.startsWith("/products/")) {
        res = path === "/index.html"
          ? new Response(null, { status: 308, headers: { Location: "/" } })
          : await env.ASSETS.fetch(req); // favicon, manifest, ... a missing file is a real 404
      } else {
        res = await servePage(env, req);
      }
    } catch (e) {
      res = errorResponse(e, req, path);
    }
    return withSecurityHeaders(res, req, path);
  },
} satisfies ExportedHandler<Env>;
