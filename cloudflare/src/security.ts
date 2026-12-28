// Password hashing, sessions, CSRF, rate limiting, Turnstile.
import { Env, HttpError, b64, b64url, clientIp, fromB64, nowIso, timingSafeEqual } from "./lib";

// ---------- Password verification ----------
// Workers Free allows 10 ms of CPU per request. A useful PBKDF2 count costs ~100 ms, so stretching on the
// server is not possible there. Instead ("server relief"):
//   browser:  proof  = PBKDF2-SHA256(password, salt = context + username, 600,000 iterations)
//   server:   stored = "v1$" + HMAC-SHA256(AUTH_PEPPER, proof)
// A leaked database is useless without the pepper (a Worker secret, never stored in D1), and even with it
// every guess still costs 600,000 iterations. A stolen database row cannot be replayed as a login,
// because the server hashes what it receives. The plain password never leaves the browser.
async function pepperedMac(env: Env, proof: string): Promise<Uint8Array> {
  if (!env.AUTH_PEPPER || env.AUTH_PEPPER.length < 32) throw new Error("AUTH_PEPPER is not configured"); // fail closed
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.AUTH_PEPPER), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(proof)));
}

export async function hashProof(env: Env, proof: string): Promise<string> {
  return `v1$${b64(await pepperedMac(env, proof))}`;
}

export async function verifyProof(env: Env, proof: string, stored: string): Promise<boolean> {
  const actual = await pepperedMac(env, proof);
  if (!stored.startsWith("v1$")) return false;
  try {
    return timingSafeEqual(actual, fromB64(stored.slice(3)));
  } catch {
    return false;
  }
}

// ---------- Sessions ----------
export const SESSION_COOKIE = "kk_session";

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface AdminSession {
  adminId: string;
  username: string;
  csrfToken: string;
}

export function sessionTtlMs(env: Env): number {
  const h = Number(env.SESSION_TTL_HOURS);
  return (Number.isFinite(h) && h > 0 ? h : 12) * 3600_000;
}

export async function createSession(env: Env, adminId: string) {
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const csrf = b64url(crypto.getRandomValues(new Uint8Array(24)));
  const ttl = sessionTtlMs(env);
  const now = new Date();
  await env.DB.batch([
    // Opportunistic cleanup keeps the table small without a cron job.
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now.toISOString()),
    // Windows are 60 s long; dropping day-old rows keeps visitor IPs from piling up.
    env.DB.prepare("DELETE FROM rate_limits WHERE window_start < ?").bind(Math.floor(now.getTime() / 1000) - 86400),
    env.DB.prepare(
      "INSERT INTO sessions (token_hash, admin_id, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(await sha256Hex(token), adminId, csrf, now.toISOString(), new Date(now.getTime() + ttl).toISOString()),
  ]);
  return { token, csrf, maxAgeSeconds: Math.floor(ttl / 1000) };
}

export function cookieValue(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return null;
}

export function sessionCookie(req: Request, token: string, maxAge: number): string {
  const secure = new URL(req.url).protocol === "https:";
  // HttpOnly: JS (and any XSS) cannot read it. SameSite=Strict: not sent on cross-site requests.
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

export function clearCookie(req: Request): string {
  return sessionCookie(req, "", 0);
}

export async function getSession(env: Env, req: Request): Promise<AdminSession | null> {
  const token = cookieValue(req, SESSION_COOKIE);
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT s.admin_id AS adminId, a.username AS username, s.csrf_token AS csrfToken, s.expires_at AS expiresAt
       FROM sessions s JOIN admins a ON a.id = s.admin_id WHERE s.token_hash = ?`,
  )
    .bind(await sha256Hex(token))
    .first<{ adminId: string; username: string; csrfToken: string; expiresAt: string }>();
  if (!row || row.expiresAt <= nowIso()) return null;
  return { adminId: row.adminId, username: row.username, csrfToken: row.csrfToken };
}

export async function destroySession(env: Env, req: Request) {
  const token = cookieValue(req, SESSION_COOKIE);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
}

/** Every /api/admin/* route except login goes through this. Returns the session or throws 401/403. */
export async function requireAdmin(env: Env, req: Request): Promise<AdminSession> {
  const session = await getSession(env, req);
  if (!session) throw new HttpError(401, "Invalid or expired session");
  const method = req.method.toUpperCase();
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    // CSRF defence in depth: (1) Origin must be same-origin or allow-listed, (2) per-session CSRF header.
    checkOrigin(env, req);
    const header = req.headers.get("x-csrf-token") || "";
    if (!timingSafeEqual(new TextEncoder().encode(header), new TextEncoder().encode(session.csrfToken))) {
      throw new HttpError(403, "Missing or invalid CSRF token");
    }
  }
  return session;
}

export function checkOrigin(env: Env, req: Request) {
  const origin = req.headers.get("origin");
  if (!origin) return; // non-browser client; the CSRF header still applies for admin routes
  const self = new URL(req.url).origin;
  const allowed = new Set([self, ...allowedOrigins(env)]);
  if (!allowed.has(origin)) throw new HttpError(403, "Origin not allowed");
}

export function allowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim().replace(/\/$/, ""))
    .filter(Boolean);
}

// ---------- Login ----------
export async function authenticate(env: Env, username: string, proof: string) {
  const admin = await env.DB.prepare("SELECT id, username, password_hash FROM admins WHERE username = ?")
    .bind(username)
    .first<{ id: string; username: string; password_hash: string }>();
  const valid = await verifyProof(env, proof, admin ? admin.password_hash : "v1$"); // same work for unknown users
  return admin && valid ? { id: admin.id, username: admin.username } : null;
}

// ---------- Rate limiting (fixed window, stored in D1 so it holds across isolates) ----------
export async function rateLimit(env: Env, key: string, limit: number, windowSeconds: number) {
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN ?2 - window_start >= ?3 THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN ?2 - window_start >= ?3 THEN ?2 ELSE window_start END
     RETURNING count, window_start`,
  )
    .bind(key, now, windowSeconds)
    .first<{ count: number; window_start: number }>();
  if (row && row.count > limit) {
    const retry = Math.max(1, windowSeconds - (now - row.window_start));
    throw new HttpError(429, "Too many requests. Please try again later.", null, { "Retry-After": String(retry) });
  }
}

export const ipKey = (scope: string, req: Request) => `${scope}:ip:${clientIp(req)}`;

// ---------- Turnstile (optional, enabled only when TURNSTILE_SECRET is configured) ----------
export async function verifyTurnstile(env: Env, req: Request, token: string | undefined) {
  if (!env.TURNSTILE_SECRET) return; // not configured: skip (documented; enable before launch)
  if (!token) throw new HttpError(400, "Verification challenge required");
  const body = new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token, remoteip: clientIp(req) });
  let result: { success?: boolean } = {};
  try {
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
    result = await r.json();
  } catch {
    throw new HttpError(503, "Verification service unavailable. Please try again.");
  }
  if (!result.success) throw new HttpError(400, "Verification failed");
}
