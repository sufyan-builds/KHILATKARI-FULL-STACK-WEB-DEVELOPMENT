// Sessions, CSRF, login, rate limiting, Turnstile. Password hashing is in password.ts.
import { Env, HttpError, b64url, clientIp, isProduction, nowIso, timingSafeEqual } from "./lib";
import { hash, verify } from "./password";

// ---------- Sessions ----------
// The __Host- prefix makes browsers refuse a cookie of this name set by another subdomain or without Secure.
// Browsers do not allow it on plain http, so local development uses the bare name.
const isHttps = (req: Request) => new URL(req.url).protocol === "https:";
export const cookieName = (req: Request) => (isHttps(req) ? "__Host-kk_session" : "kk_session");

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

/** Opportunistic cleanup instead of a cron job. Windows are 60 s long; dropping day-old rows keeps visitor IPs from piling up. */
export const expiredRows = (env: Env) => [
  env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(nowIso()),
  env.DB.prepare("DELETE FROM rate_limits WHERE window_start < ?").bind(Math.floor(Date.now() / 1000) - 86400),
];

export async function createSession(env: Env, adminId: string) {
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const csrf = b64url(crypto.getRandomValues(new Uint8Array(24)));
  const ttl = sessionTtlMs(env);
  const now = new Date();
  await env.DB.batch([
    ...expiredRows(env),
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
  // HttpOnly: JS (and any XSS) cannot read it. SameSite=Strict: not sent on cross-site requests.
  return `${cookieName(req)}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${isHttps(req) ? "; Secure" : ""}`;
}

export function clearCookie(req: Request): string {
  return sessionCookie(req, "", 0);
}

export async function getSession(env: Env, req: Request): Promise<AdminSession | null> {
  const token = cookieValue(req, cookieName(req));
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
  const token = cookieValue(req, cookieName(req));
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
export async function authenticate(env: Env, username: string, password: string) {
  const admin = await env.DB.prepare("SELECT id, username, password_hash FROM admins WHERE username = ?")
    .bind(username)
    .first<{ id: string; username: string; password_hash: string }>();
  const valid = await verify(env, password, admin?.password_hash ?? null); // same work for unknown users
  return admin && valid ? { id: admin.id, username: admin.username } : null;
}

/** Needs the current password, and signs out every session including this one (the caller issues a new one). */
export async function changePassword(env: Env, admin: AdminSession, current: string, next: string) {
  if (next === current) throw new HttpError(422, "Choose a password you have not used here before");
  if (next.toLowerCase().includes(admin.username.toLowerCase()) || new Set(next).size < 6) {
    throw new HttpError(422, "That password is too easy to guess. Leave out your username and use more different characters");
  }
  if (!(await authenticate(env, admin.username, current))) throw new HttpError(400, "Your current password is not correct");
  const stored = await hash(env, next);
  await env.DB.batch([
    env.DB.prepare("UPDATE admins SET password_hash = ? WHERE id = ?").bind(stored, admin.adminId),
    env.DB.prepare("DELETE FROM sessions WHERE admin_id = ?").bind(admin.adminId),
  ]);
}

// ---------- Rate limiting (fixed window, stored in D1 so it holds across isolates) ----------
export async function rateLimit(env: Env, key: string, limit: number, windowSeconds: number) {
  const now = Math.floor(Date.now() / 1000);
  // Once the limit is reached the WHERE clause matches nothing, so a flood costs no further database writes
  // (writes are the scarcest free-tier quota) and RETURNING gives no row.
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN ?2 - window_start >= ?3 THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN ?2 - window_start >= ?3 THEN ?2 ELSE window_start END
     WHERE count < ?4 OR ?2 - window_start >= ?3
     RETURNING count`,
  )
    .bind(key, now, windowSeconds, limit)
    .first();
  if (!row) throw new HttpError(429, "Too many requests. Please try again in a minute.", null, { "Retry-After": String(windowSeconds) });
}

/** An IPv6 customer controls a whole /64, so the limit applies to that network, not to one address in it. */
export function ipNetwork(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head, tail] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

export const ipKey = (scope: string, req: Request) => `${scope}:ip:${ipNetwork(clientIp(req))}`;

// ---------- Turnstile ----------
// Always on in production: without its keys the forms refuse to work instead of running unprotected. Local development uses Cloudflare's published test keys (.dev.vars.example).
interface Verdict { success?: boolean; "error-codes"?: string[]; action?: string; hostname?: string; metadata?: { result_with_testing_key?: boolean } }

export async function verifyTurnstile(env: Env, req: Request, token: string | undefined, action: "booking" | "login") {
  const production = isProduction(env);
  if (!env.TURNSTILE_SECRET || !env.TURNSTILE_SITE_KEY) {
    if (!production) return;
    console.error(JSON.stringify({ level: "error", at: "turnstile", message: "TURNSTILE_SECRET or TURNSTILE_SITE_KEY is not set" }));
    throw new HttpError(503, "The security check is unavailable right now. Please try again, or message us on WhatsApp.");
  }
  if (!token) throw new HttpError(400, "Please complete the security check and try again.");
  const body = new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token, remoteip: clientIp(req) });
  let v: Verdict;
  try {
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body, signal: AbortSignal.timeout(8000) });
    v = await r.json();
  } catch {
    throw new HttpError(503, "The security check is unavailable right now. Please try again, or message us on WhatsApp.");
  }
  // Trouble at Cloudflare or a wrong key is not the visitor's fault: refuse, but say that trying again can help.
  const codes = v["error-codes"] ?? [];
  if (!v.success && codes.some((c) => c === "internal-error" || c.endsWith("-input-secret"))) {
    console.error(JSON.stringify({ level: "error", at: "turnstile", message: codes.join(",") }));
    throw new HttpError(503, "The security check is unavailable right now. Please try again, or message us on WhatsApp.");
  }
  if (!v.success && codes.includes("timeout-or-duplicate")) throw new HttpError(400, "The security check has expired. Please try again.");
  const testKey = v.metadata?.result_with_testing_key === true;
  // A token solved for another form or another site is not proof for this one. Test keys report placeholder values.
  const matches = testKey ? !production : v.action === action && v.hostname === new URL(req.url).hostname;
  if (!v.success || !matches) throw new HttpError(400, "The security check did not pass. Please try again.");
}

/** Public settings the page needs. The site key is public by design; the secret never leaves the Worker. */
export const publicConfig = (env: Env) => ({
  turnstileSiteKey: env.TURNSTILE_SECRET && env.TURNSTILE_SITE_KEY ? env.TURNSTILE_SITE_KEY : null,
  /** False only where verifyTurnstile() lets a form through without a token. A page without a key but with "true" shows "unavailable". */
  turnstileRequired: isProduction(env) || !!(env.TURNSTILE_SECRET && env.TURNSTILE_SITE_KEY),
});
