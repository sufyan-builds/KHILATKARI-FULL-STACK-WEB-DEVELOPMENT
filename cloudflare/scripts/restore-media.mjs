// Puts a media backup back into storage and the database. It never overwrites or deletes a file.
// Usage: npm run restore:media -- --local [--persist-to <dir>] [--from <dir>]     rehearsal with the local copy
//        npm run restore:media -- --live [--from <dir>]                           the live site
// Restore the database first (docs/PRODUCTION.md, "Backup and recovery"). Every file is read back and compared.
import { fileURLToPath } from "node:url";
import { restore, wranglerStore } from "./media-copy.mjs";

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const local = process.argv.includes("--local");
if (local === process.argv.includes("--live")) { console.error("Say where to restore to: --local (rehearsal) or --live."); process.exit(2); }
const store = await wranglerStore({ remote: !local, persistTo: arg("--persist-to") });
if (!store.hasBucket) { console.error("R2 is not switched on in wrangler.jsonc."); process.exit(2); }
const r = await restore(store, arg("--from") ?? fileURLToPath(new URL(`../backups/media${local ? "-local" : ""}`, import.meta.url)), { say: console.log });
console.log(`\n${r.uploaded} files restored, ${r.present} were already there.`);
for (const [key, text] of Object.entries({
  damaged: "damaged in the backup", conflicts: "left alone because a different file is there", failed: "failed", notInBackup: "are not in the backup (missing or failed when it was made)",
  entriesWrong: "library entries differ from the backup", notCounted: "not counted", brokenLinks: "used by a page but not in the library",
})) if (r[key].length) console.log(`${r[key].length} ${text}: ${r[key].slice(0, 20).join(", ")}`);
console.log(r.ok ? "Restore complete and verified." : "NOT complete. Read the lines above. The command can be repeated safely.");
process.exit(r.ok ? 0 : 1);
