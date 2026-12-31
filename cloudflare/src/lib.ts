// Shared helpers: environment type, response envelope, errors, small utilities.
import type { PasswordHasher } from "./password";

export interface Env {
  DB: D1Database;
  /** Private bucket for uploads. Without it the site runs, but uploading is refused (docs/PRODUCTION.md, "Without R2"). */
  MEDIA: R2Bucket;
  ASSETS: Fetcher;
  ENVIRONMENT: string;
  SITE_URL: string;
  ALLOWED_ORIGINS: string;
  SESSION_TTL_HOURS: string;
  /** Runs scrypt. Holds no data. */
  PASSWORDS: DurableObjectNamespace<PasswordHasher>;
  /** Set both or neither. With the secret set, booking and login need a valid token. Secret: `wrangler secret put`. */
  TURNSTILE_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  /** "true" lets an admin permanently delete unused files that have been in the bin for 30 days. */
  MEDIA_PURGE_ENABLED?: string;
  /** Uploads stop here: originals and smaller copies together, see src/storage.ts. Below R2's free 10 GB, which is counted for the whole account. */
  MEDIA_MAX_GB?: string;
}

/** Anything that is not clearly local counts as production, so a missing or misspelt value gives the strict behaviour. */
export const isProduction = (env: Env) => env.ENVIRONMENT !== "development";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public data: unknown = null,
    public headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

// Same envelope the legacy FastAPI API used, so the React app keeps working unchanged.
export function ok(data: unknown = null, message = "Success", status = 200, headers: HeadersInit = {}) {
  return Response.json({ success: true, data, message }, { status, headers });
}

export function fail(message: string, status = 400, extra: Record<string, unknown> = {}, headers: HeadersInit = {}) {
  return Response.json({ success: false, message, ...extra }, { status, headers });
}

export const nowIso = () => new Date().toISOString();
export const uid = () => crypto.randomUUID();

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function clientIp(req: Request): string {
  // Cloudflare sets CF-Connecting-IP and strips any client-supplied value. Never trust X-Forwarded-For.
  return req.headers.get("cf-connecting-ip") || "local";
}

/** Escape LIKE wildcards so user search text is matched literally. Use with `ESCAPE '\'`. */
export function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (m) => "\\" + m);
}

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
