// Checks the production settings and the frontend build before a deployment. Reads local files only: no network, no account.
// Usage: node scripts/preflight.mjs        (part of `npm run prod:check` and `npm run prod:deploy`)
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { unstable_readConfig } from "wrangler";

const root = fileURLToPath(new URL("..", import.meta.url));
const c = unstable_readConfig({ config: process.argv[2] ?? `${root}wrangler.jsonc`, env: "production" }, { hideWarnings: true });
let failed = 0;
const check = (name, pass, fix) => { if (!pass) failed++; console.log(`${pass ? "OK   " : "FIX  "} ${name}${pass ? "" : `\n        ${fix}`}`); };
const note = (text) => console.log(`NOTE  ${text}`);

const v = c.vars;
let site = null;
try { site = new URL(v.SITE_URL); } catch { /* reported below */ }
check("ENVIRONMENT is production", v.ENVIRONMENT === "production", 'Set "ENVIRONMENT": "production" in env.production');
check("SITE_URL is an https address without a path", site?.protocol === "https:" && site.origin === v.SITE_URL.replace(/\/$/, ""),
  "Set SITE_URL, for example https://khilatkari.your-subdomain.workers.dev");
check("D1 database id is filled in", /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(c.d1_databases[0]?.database_id ?? "") && !/^[0-]+$/.test(c.d1_databases[0].database_id),
  "Copy the id that `npx wrangler d1 create khilatkari` printed");
check("Turnstile site key is a real one", /^0x[\w-]{15,}$/.test(v.TURNSTILE_SITE_KEY ?? ""), "Copy the SITE key (it starts with 0x) from the Turnstile page");
check("No secret is stored in the settings file", !Object.keys(v).some((k) => /SECRET|PASSWORD|TOKEN/i.test(k)), "Remove it and use `npx wrangler secret put` instead");
check("No other website may call the admin API", !v.ALLOWED_ORIGINS, "ALLOWED_ORIGINS must be empty in production");
check("Preview addresses are off", c.preview_urls === false, 'Set "preview_urls": false');
check("Exactly one public address type is on", c.workers_dev === true || (c.routes?.length ?? 0) > 0, 'Set "workers_dev": true or add "routes"');
if (site?.hostname.endsWith(".workers.dev")) {
  // Visitors are redirected to SITE_URL and Turnstile tokens must come from it, so a typing mistake here would close the site.
  check("SITE_URL belongs to this Worker", c.workers_dev === true && site.hostname.split(".")[0] === c.name && site.hostname.split(".").length === 4,
    `It must be https://${c.name}.<account subdomain>.workers.dev`);
  note(`The Turnstile widget must allow ${site.hostname} (or ${site.hostname.split(".").slice(1).join(".")}, which includes it).`);
} else if (site && c.workers_dev) note("SITE_URL is your own domain, so the workers.dev address will redirect to it.");
if (!c.r2_buckets.length) note("R2 is not connected: the site works, but the admin panel cannot upload photos or videos.");
if (v.MEDIA_PURGE_ENABLED === "true") note("Permanent deletion of old uploads is ON. Make sure you have a media backup.");

const dist = `${root}../frontend/dist`;
const built = existsSync(`${dist}/index.html`);
check("The frontend is built", built, "Run `npm run build:frontend`");
if (built) {
  const js = readdirSync(`${dist}/assets`).filter((f) => f.endsWith(".js")).map((f) => readFileSync(`${dist}/assets/${f}`, "utf8")).join("\n");
  check("The build does not call the old server", !/onrender\.com|localhost:8\d{3}/.test(js), "Remove VITE_API_URL from frontend/.env* and build again");
}
try {
  const dirty = execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim();
  if (dirty) note("There are changes that are not committed. Commit them, so you can tell later what was deployed.");
} catch { /* not a Git checkout */ }
console.log(failed ? `\n${failed} thing(s) to fix. Nothing was deployed.` : "\nReady to deploy.");
process.exitCode = failed ? 1 : 0;
