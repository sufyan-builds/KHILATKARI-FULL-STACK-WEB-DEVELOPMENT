// Creates (or resets the password of) the admin user in the LOCAL D1 database only (always passes --local).
// A random password goes to .local-admin.json and a random AUTH_PEPPER to .dev.vars. Git ignores both.
// Needs Node 22.18+ (it imports the browser's own TypeScript helper, so the two can never drift apart).
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loginProof } from "../../frontend/src/utils/loginProof.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const vars = `${root}.dev.vars`;
let pepper = existsSync(vars) ? /^AUTH_PEPPER=(\S{32,})$/m.exec(readFileSync(vars, "utf8"))?.[1] : undefined;
if (!pepper) {
  pepper = randomBytes(32).toString("base64url");
  appendFileSync(vars, `\nAUTH_PEPPER=${pepper}\n`);
}

const username = "local-admin";
const password = randomBytes(18).toString("base64url");
const stored = `v1$${createHmac("sha256", pepper).update(await loginProof(username, password)).digest("base64")}`;
const sql =
  `INSERT INTO admins (id, username, password_hash, created_at) ` +
  `VALUES ('${randomUUID()}', '${username}', '${stored}', '${new Date().toISOString()}') ` +
  `ON CONFLICT(username) DO UPDATE SET password_hash = excluded.password_hash`;

execFileSync(
  process.execPath,
  ["node_modules/wrangler/bin/wrangler.js", "d1", "execute", "DB", "--local", "--yes", "--command", sql],
  { cwd: root, stdio: ["ignore", "ignore", "inherit"] },
);
writeFileSync(`${root}.local-admin.json`, JSON.stringify({ username, password }, null, 2));
console.log("Local admin ready. Credentials are in cloudflare/.local-admin.json (ignored by git).");
console.log("Restart `npm run dev` if it was running and .dev.vars was just created.");
