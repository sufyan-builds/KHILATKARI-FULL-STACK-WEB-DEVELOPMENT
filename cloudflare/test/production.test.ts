import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import seedSql from "../seed/seed.sql?raw";
import worker from "../src/index";
import type { Env } from "../src/lib";
import { ORIGIN, PASSWORD, body, booking, call, env, login, reset } from "./helpers";

const LIVE = "https://khilatkari.example.workers.dev";
const KEYS = { TURNSTILE_SECRET: "secret", TURNSTILE_SITE_KEY: "0xsite" };
const live = (over: Partial<Env> = {}) => ({ ...env, ENVIRONMENT: "production", SITE_URL: LIVE, ...KEYS, ...over }) as Env;
const send = (e: Env, url: string, init: RequestInit = {}) => (worker.fetch as any)(new Request(url, { redirect: "manual", ...init }), e) as Promise<Response>;
const post = (e: Env, path: string, json: unknown, ip = "9.9.9.9") =>
  send(e, LIVE + path, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify(json) });

beforeEach(reset);
afterEach(() => vi.restoreAllMocks());

describe("production settings", () => {
  it("refuses sign-in and booking when a Turnstile key is missing, instead of running unprotected", async () => {
    for (const missing of [{ TURNSTILE_SECRET: "" }, { TURNSTILE_SITE_KEY: "" }]) {
      expect((await post(live(missing), "/api/admin/auth/login", { username: "owner", password: PASSWORD })).status).toBe(503);
      expect((await post(live(missing), "/api/appointments", booking)).status).toBe(503);
    }
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM appointments").first<{ n: number }>())!.n).toBe(0);
  });

  it("accepts booking and sign-in only with a token solved for that form on the exact live hostname", async () => {
    const host = new URL(LIVE).hostname;
    const forms = [
      ["booking", "/api/appointments", booking, 201],
      ["login", "/api/admin/auth/login", { username: "owner", password: PASSWORD }, 200],
    ] as const;
    let n = 0;
    for (const [action, path, json, good] of forms) {
      const attempt = async (verdict: unknown, turnstileToken: string | undefined = "t") => {
        const verify = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(verdict));
        const r = await post(live(), path, { ...json, turnstileToken }, `7.7.7.${++n}`);
        const calls = verify.mock.calls.map(([url, init]) => [String(url), String(init?.body)]);
        verify.mockRestore();
        return { status: r.status, cookie: r.headers.get("set-cookie"), calls };
      };
      const pass = { success: true, action, hostname: host };
      const refused = [
        { ...pass, success: false },
        { ...pass, action: action === "login" ? "booking" : "login" },
        { ...pass, hostname: host.split(".").slice(1).join(".") }, // the account subdomain itself
        { ...pass, hostname: host.replace("khilatkari", "another-worker") },
        { success: true }, // no action or hostname at all
        { ...pass, metadata: { result_with_testing_key: true } },
      ];
      for (const verdict of refused) expect(await attempt(verdict)).toMatchObject({ status: 400, cookie: null });
      expect(await attempt(pass, "")).toMatchObject({ status: 400, cookie: null, calls: [] }); // no token: refused before asking Cloudflare
      const ok = await attempt(pass);
      expect(ok.status).toBe(good);
      expect(ok.calls).toHaveLength(1);
      expect(ok.calls[0][0]).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
      expect(ok.calls[0][1]).toContain("secret=secret&response=t");
    }
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM appointments").first<{ n: number }>())!.n).toBe(1);
  });

  it("treats a missing or misspelt ENVIRONMENT as production", async () => {
    for (const ENVIRONMENT of ["", "Production", "prod", undefined as unknown as string]) {
      expect((await post(live({ ENVIRONMENT, TURNSTILE_SECRET: "" }), "/api/admin/auth/login", { username: "owner", password: PASSWORD })).status).toBe(503);
    }
  });

  it("has one address: http and other hostnames are sent to SITE_URL, and cannot be used to sign in", async () => {
    for (const from of [LIVE.replace("https", "http"), "https://other.example"]) {
      const r = await send(live(), from + "/collections?a=1");
      expect([r.status, r.headers.get("location")]).toEqual([308, LIVE + "/collections?a=1"]);
      expect((await send(live(), from + "/api/admin/auth/login", { method: "POST", body: "{}" })).status).toBe(403);
    }
    expect((await send(live(), LIVE + "/api/health")).status).toBe(200);
    expect((await send(live(), "http://khilatkari.example.workers.dev//evil.example/")).headers.get("location")).toBe(LIVE + "//evil.example/");
  });
});

describe("sign-in under pressure", () => {
  it("limits all addresses together, but only counts attempts that passed the security check", async () => {
    await env.DB.prepare("INSERT INTO rate_limits VALUES ('login:all', ?, 30)").bind(Math.floor(Date.now() / 1000)).run();
    const r = await call("/api/admin/auth/login", { method: "POST", ip: "8.8.4.4", json: { username: "owner", password: PASSWORD } });
    expect(r.status).toBe(429);

    await env.DB.prepare("DELETE FROM rate_limits").run();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ success: false }));
    expect((await post(live(), "/api/admin/auth/login", { username: "owner", password: PASSWORD, turnstileToken: "bad" })).status).toBe(400);
    expect(await env.DB.prepare("SELECT 1 FROM rate_limits WHERE key = 'login:all'").first()).toBeNull();
  });

  it("answers 503, never 'wrong password' or a session, when hashing fails", async () => {
    const PASSWORDS = { idFromName: () => "x", get: () => ({ verify: async () => { throw new Error("exceeded its CPU time limit"); } }) };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await (worker.fetch as any)(new Request(ORIGIN + "/api/admin/auth/login", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "owner", password: PASSWORD }),
    }), { ...env, PASSWORDS });
    expect(r.status).toBe(503);
    expect(r.headers.get("set-cookie")).toBeNull();
    expect(JSON.stringify(await body(r))).not.toContain("CPU");
  });

  it("keeps no data in the hashing object", async () => {
    await login();
    const stub = env.PASSWORDS.get(env.PASSWORDS.idFromName("login"));
    expect(await runInDurableObject(stub as any, async (_o: unknown, state: DurableObjectState) => (await state.storage.list()).size)).toBe(0);
  });

  it("refuses a new password that is the old one, contains the username or repeats a few characters", async () => {
    const session = await login();
    for (const newPassword of [PASSWORD, "my-Owner-login-2027", "aabbaabbaabbaabb"]) {
      const r = await call("/api/admin/auth/password", { method: "POST", session, json: { currentPassword: PASSWORD, newPassword }, ip: newPassword.length + ".1.1.1" });
      expect(r.status).toBe(422);
    }
    expect((await call("/api/admin/stats", { session })).status).toBe(200);
  });

  it("clears old visitor addresses and sessions when a booking arrives", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO rate_limits VALUES ('login:ip:1.2.3.4', 1000, 1)"),
      env.DB.prepare("INSERT INTO sessions VALUES ('old','a1','c','2020-01-01T00:00:00.000Z','2020-01-02T00:00:00.000Z')"),
    ]);
    expect((await call("/api/appointments", { method: "POST", json: booking })).status).toBe(201);
    expect(await env.DB.prepare("SELECT 1 FROM rate_limits WHERE key LIKE '%1.2.3.4'").first()).toBeNull();
    expect(await env.DB.prepare("SELECT 1 FROM sessions").first()).toBeNull();
  });
});

describe("storage care", () => {
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const upload = (session: any) => call("/api/admin/upload?name=a.jpg", { method: "POST", session, body: JPEG, headers: { "content-length": "8" } });

  it("stops uploads at the free limit and leaves nothing behind", async () => {
    const session = await login();
    await env.DB.prepare("INSERT INTO media_assets (id,r2_key,content_type,size_bytes,created_at) VALUES ('big','uploads/big.mp4','video/mp4',6999999995,'2026-01-01')").run();
    const before = (await env.MEDIA.list()).objects.length;
    const r = await upload(session);
    expect(r.status).toBe(409);
    expect((await body(r)).message).toContain("7 GB");
    expect((await env.MEDIA.list()).objects.length).toBe(before);
  });

  it("reports missing and unrecorded files, and changes nothing", async () => {
    for (const o of (await env.MEDIA.list()).objects) await env.MEDIA.delete(o.key);
    const session = await login();
    const key = (await body(await upload(session))).data.urls[0].slice("/media/".length);
    await env.MEDIA.put(`variants/${key}/w480`, "x");
    expect((await body(await call("/api/admin/media/check", { session }))).data).toMatchObject({ objects: 2, bytes: 9, missing: [], unrecorded: [] });

    await env.MEDIA.put("uploads/2026-01/lost.jpg", "lost");
    await env.DB.prepare("INSERT INTO media_assets (id,r2_key,content_type,size_bytes,created_at) VALUES ('gone','uploads/gone.jpg','image/jpeg',5,'2026-01-01')").run();
    const r = (await body(await call("/api/admin/media/check", { session }))).data;
    expect(r.missing).toEqual([{ key: "uploads/gone.jpg", name: null }]);
    expect(r.unrecorded).toEqual([{ key: "uploads/2026-01/lost.jpg", sizeBytes: 4 }]);
    expect((await env.MEDIA.list()).objects.length).toBe(3);
    expect((await call("/api/admin/media/check")).status).toBe(401);
  });

  it("runs without R2: pages work, uploading explains itself", async () => {
    const session = await login();
    const e = { ...env, MEDIA: undefined } as unknown as Env;
    const headers = { cookie: session.cookie, "x-csrf-token": session.csrf, "content-length": "8" };
    expect((await send(e, ORIGIN + "/api/homepage")).status).toBe(200);
    expect((await send(e, ORIGIN + "/api/admin/media", { headers })).status).toBe(200);
    expect((await send(e, ORIGIN + "/media/uploads/x.jpg")).status).toBe(404);
    const r = await send(e, ORIGIN + "/api/admin/upload?name=a.jpg", { method: "POST", headers, body: JPEG });
    expect([r.status, (await body(r)).message]).toEqual([409, "Photo and video storage is not switched on for this website yet."]);
  });
});

describe("starting data", () => {
  const run = () => env.DB.batch(seedSql.split(/;\r?\n(?=INSERT|$)/).map((x) => x.replace(/^--.*\r?\n/, "").trim()).filter(Boolean).map((s) => env.DB.prepare(s)));
  const count = async (t: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<{ n: number }>())!.n;

  it("loads once; a second run cannot bring deleted items back or undo edits", async () => {
    await env.DB.prepare("DELETE FROM categories").run();
    await run();
    expect([await count("products"), await count("categories"), await count("media_issues")]).toEqual([2, 6, 1]);
    await env.DB.prepare("DELETE FROM products WHERE slug LIKE 'elegant%'").run();
    await env.DB.prepare("UPDATE categories SET name = 'Renamed' WHERE slug = 'kamdani'").run();
    await run();
    expect([await count("products"), await count("categories")]).toEqual([1, 6]);
    expect(await env.DB.prepare("SELECT 1 FROM categories WHERE name = 'Renamed'").first()).not.toBeNull();
  });

  it("keeps the reference to the missing saree video", async () => {
    await env.DB.prepare("DELETE FROM categories").run();
    await run();
    const r = await env.DB.prepare(`SELECT COUNT(*) AS n FROM product_media m JOIN media_issues i ON i.url = m.url
      WHERE m.kind = 'video' AND i.status = 'unresolved'`).first<{ n: number }>();
    expect(r!.n).toBe(1);
  });
});
