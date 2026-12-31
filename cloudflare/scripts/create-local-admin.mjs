// Creates (or resets the password of) the admin user in the LOCAL D1 database only (always passes --local).
// With --sql <file> --username <name> --out <file> it touches no database at all: it writes the SQL for you to
// run at cutover (docs/MIGRATION.md) and the generated password to the --out file.
// A random password goes to .local-admin.json, which Git ignores. Existing sessions of that user are ended.
import { randomBytes, randomUUID, scryptSync } from "node:crypto";
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
// Optional: --persist-to <dir> --out <file> (used by the browser tests, so they never touch your local data)
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const persistTo = arg("--persist-to");
const out = arg("--out") ?? `${root}.local-admin.json`;
const sqlFile = arg("--sql");
const username = arg("--username") ?? "local-admin";
if (!/^[\w.@-]{3,64}$/.test(username)) throw new Error("Use 3 to 64 letters, digits, dots, dashes or underscores for the username.");
if (sqlFile && !arg("--out")) throw new Error("--sql also needs --out <file> for the generated password.");
const password = randomBytes(18).toString("base64url");
// Same format and parameters as src/password.ts; scripts/smoke.mjs proves the two agree by signing in.
const salt = randomBytes(16);
const b64 = (b) => b.toString("base64").replace(/=+$/, "");
const stored = `$scrypt$ln=15,r=8,p=3$${b64(salt)}$${b64(scryptSync(password, salt, 32, { N: 2 ** 15, r: 8, p: 3, maxmem: 2 ** 26 }))}`;
const sql =
  `INSERT INTO admins (id, username, password_hash, created_at) ` +
  `VALUES ('${randomUUID()}', '${username}', '${stored}', '${new Date().toISOString()}') ` +
  `ON CONFLICT(username) DO UPDATE SET password_hash = excluded.password_hash; ` +
  `DELETE FROM sessions WHERE admin_id = (SELECT id FROM admins WHERE username = '${username}');`;

if (sqlFile) writeFileSync(sqlFile, sql + "\n");
else execFileSync(
  process.execPath,
  ["node_modules/wrangler/bin/wrangler.js", "d1", "execute", "DB", "--local", "--yes", ...(persistTo ? ["--persist-to", persistTo] : []), "--command", sql],
  { cwd: root, stdio: ["ignore", "ignore", "inherit"] },
);
writeFileSync(out, JSON.stringify({ username, password }, null, 2));
console.log(sqlFile ? `SQL written to ${sqlFile}, password to ${out}. Delete both after cutover.` : `Local admin ready. Credentials are in ${out} (ignored by git).`);
