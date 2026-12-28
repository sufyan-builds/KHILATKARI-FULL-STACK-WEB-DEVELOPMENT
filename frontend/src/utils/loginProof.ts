// Turns the admin password into the login proof the Worker expects (see cloudflare/src/security.ts).
// cloudflare/scripts/create-local-admin.mjs and the tests use the same constants.
// No imports, so the Worker tests can load this exact file.
export const PROOF_ITERATIONS = 600_000;
export const PROOF_CONTEXT = "khilatkari-admin-v1:";

export async function loginProof(username: string, password: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  const salt = enc.encode(PROOF_CONTEXT + username.trim().toLowerCase());
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: PROOF_ITERATIONS }, key, 256);
  return btoa(String.fromCharCode(...new Uint8Array(bits)));
}
