import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { hashProof, verifyProof } from "../src/security";
import { BAD_PROOF, ORIGIN, PROOF, body, booking, call, env, login, reset } from "./helpers";

beforeEach(reset);
afterEach(() => vi.restoreAllMocks());

const ADMIN_ROUTES: [string, string][] = [
  ["GET", "/api/admin/stats"], ["GET", "/api/admin/products"], ["GET", "/api/admin/products/x"], ["POST", "/api/admin/products"],
  ["PUT", "/api/admin/products/x"], ["DELETE", "/api/admin/products/x"], ["GET", "/api/admin/categories"],
  ["POST", "/api/admin/categories"], ["PUT", "/api/admin/categories/c1"], ["DELETE", "/api/admin/categories/c1"],
  ["POST", "/api/admin/categories/reassign"], ["GET", "/api/admin/appointments"], ["GET", "/api/admin/appointments/x"],
  ["PUT", "/api/admin/appointments/x"], ["PATCH", "/api/admin/appointments/x/status"], ["GET", "/api/admin/homepage"],
  ["PUT", "/api/admin/homepage"], ["POST", "/api/admin/homepage/reset"], ["POST", "/api/admin/upload"],
  ["POST", "/api/admin/auth/logout"],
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
    const r = await call("/api/admin/auth/login", { method: "POST", json: { username: "owner", proof: PROOF } });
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
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "owner", proof: PROOF }),
    }), env);
    expect(r.headers.get("set-cookie")).toMatch(/Secure/);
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
  it("answers identically for a wrong password and an unknown user", async () => {
    const a = await call("/api/admin/auth/login", { method: "POST", json: { username: "owner", proof: BAD_PROOF } });
    const b = await call("/api/admin/auth/login", { method: "POST", json: { username: "nobody", proof: BAD_PROOF } });
    expect([a.status, b.status]).toEqual([401, 401]);
    expect(await a.text()).toBe(await b.text());
  });

  it("limits attempts per IP and recovers after the window", async () => {
    const attempt = (ip: string) => call("/api/admin/auth/login", { method: "POST", ip, json: { username: "owner", proof: BAD_PROOF } });
    for (let i = 0; i < 5; i++) expect((await attempt("203.0.113.1")).status).toBe(401);
    const blocked = await attempt("203.0.113.1");
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await attempt("203.0.113.2")).status).toBe(401);
    await env.DB.prepare("UPDATE rate_limits SET window_start = window_start - 61").run();
    expect((await attempt("203.0.113.1")).status).toBe(401);
  });

  it("never stores a value that can be replayed as a login", async () => {
    const stored = (await env.DB.prepare("SELECT password_hash h FROM admins").first<{ h: string }>())!.h;
    expect(stored).not.toContain(PROOF);
    const r = await call("/api/admin/auth/login", { method: "POST", json: { username: "owner", proof: stored.slice(3) } });
    expect(r.status).toBe(401);
  });

  it("depends on the pepper, fails closed without it and rejects malformed hashes", async () => {
    const h = await hashProof(env, PROOF);
    expect(await verifyProof(env, PROOF, h)).toBe(true);
    expect(await verifyProof(env, BAD_PROOF, h)).toBe(false);
    expect(await verifyProof({ ...env, AUTH_PEPPER: "another-pepper-0123456789abcdef-000" }, PROOF, h)).toBe(false);
    await expect(verifyProof({ ...env, AUTH_PEPPER: undefined }, PROOF, h)).rejects.toThrow(/AUTH_PEPPER/);
    for (const bad of ["", "plain", "v1$", "v1$***", "$2b$12$abcdefghijklmnopqrstuv"]) expect(await verifyProof(env, PROOF, bad)).toBe(false);
  });

  it("rejects a plain password or a malformed proof", async () => {
    for (const json of [{ username: "owner", password: "x" }, { username: "owner", proof: "short" }]) {
      expect((await call("/api/admin/auth/login", { method: "POST", json })).status).toBe(422);
    }
  });
});

describe("Turnstile (enabled only when a secret is configured; Cloudflare's endpoint is mocked)", () => {
  const post = (json: unknown) => worker.fetch(new Request(ORIGIN + "/api/appointments", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(json),
  }), { ...env, TURNSTILE_SECRET: "mock-secret" });

  it("requires a token, honours the verdict and fails closed", async () => {
    expect((await post(booking)).status).toBe(400);
    const f = vi.spyOn(globalThis, "fetch");
    f.mockResolvedValueOnce(Response.json({ success: false }));
    expect((await post({ ...booking, turnstileToken: "t" })).status).toBe(400);
    f.mockResolvedValueOnce(Response.json({ success: true }));
    expect((await post({ ...booking, turnstileToken: "t" })).status).toBe(201);
    await env.DB.prepare("DELETE FROM rate_limits").run();
    f.mockRejectedValueOnce(new Error("down"));
    expect((await post({ ...booking, turnstileToken: "t" })).status).toBe(503);
  });
});
