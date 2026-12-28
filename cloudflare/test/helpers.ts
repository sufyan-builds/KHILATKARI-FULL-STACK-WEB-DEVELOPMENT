import { env as rawEnv, SELF } from "cloudflare:test";
import type { Env } from "../src/lib";
import { hashProof } from "../src/security";

export const env = rawEnv as unknown as Env;
export const ORIGIN = "http://localhost:8787";
// Fixed 32-byte stand-in: the Workers runtime refuses PBKDF2 above 100,000 iterations, so the real 600,000-iteration
// browser derivation cannot run in here. scripts/smoke.mjs exercises the real frontend code against a running Worker.
export const PROOF = "A".repeat(43) + "=";
export const BAD_PROOF = "B".repeat(42) + "A=";

export async function reset() {
  const tables = ["appointments", "product_media", "products", "categories", "homepage_content", "media_issues",
    "media_assets", "sessions", "rate_limits", "admins"];
  await env.DB.batch(tables.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO admins VALUES ('a1','owner',?,?)").bind(await hashProof(env, PROOF), now),
    ...[["c1", "Chikankari", "chikankari"], ["c2", "Kamdani", "kamdani"], ["c3", "Gota & Mukesh", "gota-mukesh"]].map(([id, n, s], i) =>
      env.DB.prepare("INSERT INTO categories (id,name,slug,display_order,created_at,updated_at) VALUES (?,?,?,?,?,?)").bind(id, n, s, i, now, now)),
  ]);
}

export interface Session { cookie: string; csrf: string }

export function call(path: string, init: RequestInit & { json?: unknown; session?: Session | null; ip?: string } = {}) {
  const { json, session, ip, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (json !== undefined) { headers.set("content-type", "application/json"); rest.body = JSON.stringify(json); }
  if (session) { headers.set("cookie", session.cookie); if (!headers.has("x-csrf-token")) headers.set("x-csrf-token", session.csrf); }
  if (ip) headers.set("cf-connecting-ip", ip);
  return SELF.fetch(ORIGIN + path, { redirect: "manual", ...rest, headers });
}

export async function login(): Promise<Session> {
  const r = await call("/api/admin/auth/login", { method: "POST", json: { username: "owner", proof: PROOF } });
  if (r.status !== 200) throw new Error("login failed " + r.status);
  const body = (await r.json()) as any;
  return { cookie: r.headers.get("set-cookie")!.split(";")[0], csrf: body.data.csrfToken };
}

export const body = async (r: Response) => (await r.json()) as any;

export const booking = {
  customerName: "Test Customer", phone: "0300-1234567", email: "", city: "Lahore", preferredDate: "2027-01-15",
  preferredTime: "Afternoon (2:00 PM - 5:00 PM)", collection: "Kamdani", message: "",
};
