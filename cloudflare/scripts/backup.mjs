// Saves a copy of the LIVE database to backups/. It only reads. You must be signed in to wrangler with your own account.
// Usage: npm run prod:backup      The file holds customer names and phone numbers: keep it private. Git ignores backups/.
import { execFileSync } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("..", import.meta.url));
const local = process.argv.includes("--local"); // for rehearsing the backup with the local database
mkdirSync(`${root}backups`, { recursive: true });
const file = `backups/${local ? "local" : "khilatkari"}-${new Date().toISOString().replace(/[:.]/g, "-")}.sql`;
execFileSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "d1", "export", "DB", ...(local ? ["--local"] : ["--remote", "--env", "production"]), "--output", file], { cwd: root, stdio: "inherit" });
console.log(`Saved ${file} (${Math.ceil(statSync(root + file).size / 1024)} KB)`);
