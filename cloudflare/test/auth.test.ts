import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { hashPassword, verifyPassword } from "../src/password";
import { ipNetwork } from "../src/security";
import { PASSWORD, body, booking, call, env, login, reset } from "./helpers";

beforeEach(reset);
afterEach(() => vi.restoreAllMocks());

const ADMIN_ROUTES: [string, string][] = [
  ["GET", "/api/admin/stats"], ["GET", "/api/admin/products"], ["GET", "/api/admin/products/x"], ["POST", "/api/admin/products"],
  ["PUT", "/api/admin/products/x"], ["DELETE", "/api/admin/products/x"], ["GET", "/api/admin/categories"],
  ["POST", "/api/admin/categories"], ["PUT", "/api/admin/categories/c1"], ["DELETE", "/api/admin/categories/c1"],
  ["POST", "/api/admin/categories/reassign"], ["GET", "/api/admin/appointments"], ["GET", "/api/admin/appointments/x"],
  ["PUT", "/api/admin/appointments/x"], ["PATCH", "/api/admin/appointments/x/status"], ["GET", "/api/admin/homepage"],
  ["PUT", "/api/admin/homepage"], ["POST", "/api/admin/homepage/reset"], ["POST", "/api/admin/upload"],
  ["POST", "/api/admin/auth/logout"], ["POST", "/api/admin/auth/password"], ["POST", "/api/admin/upload/variant"],
  ["GET", "/api/admin/media"], ["POST", "/api/admin/media/x/trash"], ["POST", "/api/admin/media/x/restore"], ["DELETE", "/api/admin/media/x"],
];

describe("authorization", () => {
  it.each(ADMIN_ROUTES)("%s %s needs a session", async (method, path) => {
    expect((await call(path, { method })).status).toBe(401);
  });

  it.each(ADMIN_ROUTES.filter(([m]) => m !== "GET"))("%s %s needs the CSRF token", async (method, path) => {
    const s = await login();
    expect((await call(path, { method, session: s, headers: { "x-csrf-token": "wrong" } })).status).toBe(403);
  });

  it("rejects a foreign Origin even with a valid session and CSRF token", async () => {
    const s = await login();
    const r = await call("/api/admin/products", { method: "POST", session: s, json: { name: "Nope" }, headers: { origin: "https://evil.vercel.app" } });
    expect(r.status).toBe(403);
  });

  it("sends no CORS headers to other origins", async () => {
    const r = await call("/api/products", { headers: { origin: "https://evil.vercel.app" } });
    expect(r.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("sessions", () => {
  it("sets a hardened cookie, never exposes the token and stores only its hash", async () => {
    const r = await call("/api/admin/auth/login", { method: "POST", json: { username: "owner", password: PASSWORD } });
    const cookie = r.headers.get("set-cookie")!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Max-Age=43200/);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const token = cookie.split(";")[0].split("=")[1];
    expect(JSON.stringify(await body(r))).not.toContain(token);
    const row = await env.DB.prepare("SELECT token_hash FROM sessions").first<{ token_hash: string }>();
    expect(row!.token_hash).not.toBe(token);
  });

  it("adds Secure and HSTS over https", async () => {
    const r = await worker.fetch(new Request("https://shop.test/api/admin/auth/login", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "owner", password: PASSWORD }),
    }), env);
    expect(r.headers.get("set-cookie")).toMatch(/^__Host-kk_session=.*Secure/);
    expect(r.headers.get("strict-transport-security")).toContain("max-age");
  });

  it("restores a session, and logout ends it on the server", async () => {
    const s = await login();
    expect((await body(await call("/api/admin/auth/me", { session: s }))).data.username).toBe("owner");
    expect((await call("/api/admin/auth/logout", { method: "POST", session: s })).status).toBe(200);
    expect((await call("/api/admin/stats", { session: s })).status).toBe(401); // the same cookie is now useless
  });

  it("rejects expired and forged sessions", async () => {
    const s = await login();
    await env.DB.prepare("UPDATE sessions SET expires_at = '2020-01-01T00:00:00.000Z'").run();
    expect((await call("/api/admin/stats", { session: s })).status).toBe(401);
    expect((await call("/api/admin/stats", { session: { cookie: "kk_session=forged", csrf: "x" } })).status).toBe(401);
  });
});

describe("login", () => {
  const attemptWith = (password: string) => call("/api/admin/auth/login", { method: "POST", json: { username: "owner", password } });

  it("answers identically for a wrong password and an unknown user", async () => {
    const a = await call("/api/admin/auth/login", { method: "POST", json: { username: "owner", password: "wrong password" } });
    const b = await call("/api/admin/auth/login", { method: "POST", json: { username: "nobody", password: "wrong password" } });
    expect([a.status, b.status]).toEqual([401, 401]);
    expect(await a.text()).toBe(await b.text());
  });

  it("limits attempts per IP and recovers after the window", async () => {
    const attempt = (ip: string) => call("/api/admin/auth/login", { method: "POST", ip, json: { username: "owner", password: "wrong password" } });
    for (let i = 0; i < 5; i++) expect((await attempt("203.0.113.1")).status).toBe(401);
    const blocked = await attempt("203.0.113.1");
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await attempt("203.0.113.2")).status).toBe(401);
    await env.DB.prepare("UPDATE rate_limits SET window_start = window_start - 61").run();
    expect((await attempt("203.0.113.1")).status).toBe(401);
  });

  it("stores a salted scrypt hash that is useless as a password", async () => {
    const stored = (await env.DB.prepare("SELECT password_hash h FROM admins").first<{ h: string }>())!.h;
    expect(stored).toMatch(/^\$scrypt\$ln=15,r=8,p=3\$/);
    expect(stored).not.toContain(PASSWORD);
    expect(hashPassword(PASSWORD)).not.toBe(stored); // a new salt every time
    expect((await attemptWith(stored)).status).toBe(401);
  });

  it("matches the published scrypt test vector (RFC 7914, section 12)", async () => {
    const { scryptSync } = await import("node:crypto");
    expect(scryptSync("password", "NaCl", 64, { N: 1024, r: 8, p: 16 }).toString("hex")).toMatch(/^fdbabe1c9d3472007856e7190d01e9fe7c6ad7cbc8237830e77376634b3731622eaf30d92e22a3886ff109279d9830dac727afb94a83ee6d8360cbdfa2cc0640$/);
  });

  it("rejects old, malformed and out-of-range hashes", () => {
    const good = hashPassword("pw");
    expect(verifyPassword("pw", good)).toBe(true);
    expect(verifyPassword("PW", good)).toBe(false);
    for (const bad of [null, "", "plain", "v1$AAAA", "$2b$12$abcdefghijklmnopqrstuv", good.replace("ln=15", "ln=30"), good.replace("ln=15", "ln=01"), good + "x"]) {
      expect(verifyPassword("pw", bad)).toBe(false);
    }
  });

  it("changes the password, signs out other sessions and keeps this browser signed in", async () => {
    const other = await login();
    const s = await login();
    const change = (json: unknown) => call("/api/admin/auth/password", { method: "POST", session: s, json });
    expect((await change({ currentPassword: "wrong", newPassword: "a brand new password" })).status).toBe(400);
    expect((await change({ currentPassword: PASSWORD, newPassword: "short" })).status).toBe(422);
    const r = await change({ currentPassword: PASSWORD, newPassword: "a brand new password" });
    expect(r.status).toBe(200);
    const fresh = { cookie: r.headers.get("set-cookie")!.split(";")[0], csrf: (await body(r)).data.csrfToken };
    expect((await call("/api/admin/stats", { session: fresh })).status).toBe(200);
    for (const old of [other, s]) expect((await call("/api/admin/stats", { session: old })).status).toBe(401);
    expect((await attemptWith(PASSWORD)).status).toBe(401);
    expect((await attemptWith("a brand new password")).status).toBe(200);
  });

  it("stops writing to the database once an address is blocked, and treats an IPv6 /64 as one visitor", async () => {
    const from = (ip: string) => call("/api/admin/auth/login", { method: "POST", ip, json: { username: "", password: "" } });
    for (let i = 0; i < 9; i++) await from(`2001:db8:1:2::${i + 1}`);
    expect(await env.DB.prepare("SELECT key, count FROM rate_limits").all().then((r) => r.results)).toEqual([{ key: "login:ip:2001:db8:1:2::/64", count: 5 }]);
    expect((await from("2001:db8:1:2:ffff::1")).status).toBe(429);
    expect((await from("2001:db8:1:3::1")).status).toBe(422);
    expect(["::1", "2001:0db8:0001:0002:0:0:0:1", "203.0.113.9"].map(ipNetwork)).toEqual(["0:0:0:0::/64", "2001:db8:1:2::/64", "203.0.113.9"]);
  });

  it("signing in again ends this browser's previous session", async () => {
    const first = await login();
    await call("/api/admin/auth/login", { method: "POST", session: first, json: { username: "owner", password: PASSWORD } });
    expect((await call("/api/admin/stats", { session: first })).status).toBe(401);
  });
});

describe("Turnstile (Cloudflare's endpoint is mocked)", () => {
  const booked = (json: unknown, extra = {}) => worker.fetch(new Request("https://shop.test/api/appointments", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json),
  }), { ...env, TURNSTILE_SECRET: "mock-secret", TURNSTILE_SITE_KEY: "site-key", ...extra });
  const token = { ...booking, turnstileToken: "t" };
  const verdict = (v: unknown) => vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(v));
  const pass = { success: true, action: "booking", hostname: "shop.test" };

  it("requires a token, honours the verdict and fails closed", async () => {
    expect((await booked(booking)).status).toBe(400);
    verdict({ success: false });
    expect((await booked(token)).status).toBe(400);
    verdict(pass);
    expect((await booked(token)).status).toBe(201);
    await env.DB.prepare("DELETE FROM rate_limits").run();
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("down"));
    expect((await booked(token)).status).toBe(503);
  });

  it("tells an expired or used token from trouble at Cloudflare, and refuses both", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    verdict({ success: false, "error-codes": ["timeout-or-duplicate"] });
    const used = await booked(token);
    expect([used.status, (await used.json<any>()).message]).toEqual([400, "The security check has expired. Please try again."]);
    for (const code of ["internal-error", "invalid-input-secret"]) {
      verdict({ success: false, "error-codes": [code] });
      const r = await booked(token);
      expect(r.status).toBe(503);
      expect(await r.text()).not.toContain(code);
      await env.DB.prepare("DELETE FROM rate_limits").run();
    }
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("<html>bad gateway", { status: 502 }));
    expect((await booked(token)).status).toBe(503);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM appointments").first("n")).toBe(0);
  });

  it("rejects a token made for another form or another site", async () => {
    verdict({ ...pass, action: "login" });
    expect((await booked(token)).status).toBe(400);
    verdict({ ...pass, hostname: "evil.test" });
    expect((await booked(token)).status).toBe(400);
  });

  it("accepts Cloudflare's test keys in development and refuses them in production", async () => {
    const test = { success: true, action: "", hostname: "example.com", metadata: { result_with_testing_key: true } };
    verdict(test);
    expect((await booked(token)).status).toBe(201);
    verdict(test);
    expect((await booked(token, { ENVIRONMENT: "production", SITE_URL: "https://shop.test" })).status).toBe(400);
  });

  it("publishes the site key only, and nothing when switched off", async () => {
    const config = async (e: any) => (await worker.fetch(new Request("https://shop.test/api/config"), e)).text();
    const on = await config({ ...env, TURNSTILE_SECRET: "mock-secret", TURNSTILE_SITE_KEY: "site-key" });
    expect(on).toContain("site-key");
    expect(on).not.toContain("mock-secret");
    expect(JSON.parse(on).data.turnstileRequired).toBe(true);
    expect(JSON.parse(await config(env)).data).toEqual({ turnstileSiteKey: null, turnstileRequired: false });
    // in production a missing key means "unavailable", never "not needed"
    for (const half of [{}, { TURNSTILE_SITE_KEY: "site-key" }, { TURNSTILE_SECRET: "mock-secret" }]) {
      expect(JSON.parse(await config({ ...env, ENVIRONMENT: "production", SITE_URL: "https://shop.test", ...half })).data).toEqual({ turnstileSiteKey: null, turnstileRequired: true });
    }
  });
});
