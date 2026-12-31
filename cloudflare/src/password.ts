// Password hashing: standard salted scrypt from node:crypto, on the server. No custom construction.
// Parameters are one of the equivalent minimums in the OWASP Password Storage Cheat Sheet (N=2^15, r=8, p=3; 32 MB).
//
// It runs in a Durable Object because a plain Worker on the Free plan gets 10 ms of CPU per request, while a
// Durable Object gets 30 s (evidence: docs/PRODUCTION.md, "Free plan"). The object holds no data. One instance hashes one password
// at a time, which also caps how fast anybody can guess, however many addresses they use.
import { DurableObject } from "cloudflare:workers";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { type Env, HttpError } from "./lib";

const LN = 15, R = 8, P = 3, KEY_BYTES = 32;
const derive = (password: string, salt: Uint8Array, ln: number, r: number, p: number, length: number) =>
  scryptSync(password, salt, length, { N: 2 ** ln, r, p, maxmem: 256 * 2 ** ln * r });

/** PHC string: $scrypt$ln=15,r=8,p=3$<salt>$<hash>. scripts/create-local-admin.mjs writes the same format. */
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const b64 = (b: Buffer) => b.toString("base64").replace(/=+$/, "");
  return `$scrypt$ln=${LN},r=${R},p=${P}$${b64(salt)}$${b64(derive(password, salt, LN, R, P, KEY_BYTES))}`;
}

const FORMAT = /^\$scrypt\$ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/]{22,86})\$([A-Za-z0-9+/]{43})$/;
// Verified against when the user does not exist or the stored value is unusable, so both cases cost the same.
const DUMMY = `$scrypt$ln=${LN},r=${R},p=${P}$${"A".repeat(22)}$${"A".repeat(43)}`;

export function verifyPassword(password: string, stored: string | null): boolean {
  let m = FORMAT.exec(stored ?? "");
  const usable = !!m && +m[1] >= 14 && +m[1] <= 16 && +m[2] === 8 && +m[3] >= 1 && +m[3] <= 5;
  if (!usable) m = FORMAT.exec(DUMMY);
  const expected = Buffer.from(m![5], "base64");
  const actual = derive(password, Buffer.from(m![4], "base64"), +m![1], +m![2], +m![3], expected.length);
  return timingSafeEqual(actual, expected) && usable;
}

export class PasswordHasher extends DurableObject<Env> {
  hash(password: string): string {
    return hashPassword(password);
  }
  verify(password: string, stored: string | null): boolean {
    return verifyPassword(password, stored);
  }
}

async function hasher<T>(env: Env, work: (o: DurableObjectStub<PasswordHasher>) => Promise<T>): Promise<T> {
  try {
    return await work(env.PASSWORDS.get(env.PASSWORDS.idFromName("login")));
  } catch (e) {
    // Overloaded, reset or over a limit. Never treated as a right or a wrong password.
    console.error(JSON.stringify({ level: "error", at: "passwords", message: String(e) }));
    throw new HttpError(503, "Sign-in is busy right now. Please try again in a minute.", null, { "Retry-After": "60" });
  }
}
export const hash = (env: Env, password: string) => hasher<string>(env, async (o) => await o.hash(password));
export const verify = (env: Env, password: string, stored: string | null) => hasher<boolean>(env, async (o) => await o.verify(password, stored));
