// Saves every photo and video of the LIVE site to backups/media/: the original R2 files, their smaller copies, and the files
// still shown from Cloudinary. It only reads. You must be signed in to wrangler with your own account.
// Usage: npm run backup:media            the live site
//        npm run backup:media -- --local [--persist-to <dir>] [--to <dir>]     rehearsal with the local copy
// The site's built-in images (/images) are part of the Git repository and are not copied here.
import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { backup, wranglerStore } from "./media-copy.mjs";

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const local = process.argv.includes("--local");
const dir = arg("--to") ?? fileURLToPath(new URL(`../backups/media${local ? "-local" : ""}`, import.meta.url));
const store = await wranglerStore({ remote: !local, persistTo: arg("--persist-to") });
if (!store.hasBucket) console.log("R2 is not switched on in wrangler.jsonc, so only files from other addresses are saved.");
const external = async (url, to) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (r.status === 404 || r.status === 410) return false;
  if (!r.ok) throw new Error(`answer ${r.status}`);
  await pipeline(Readable.fromWeb(r.body), createWriteStream(to));
  return true;
};
const r = await backup(store, dir, { external, say: console.log });
console.log(`\n${r.total} files: ${r.saved} saved, ${r.kept} already here and intact, ${r.missing.length} missing in storage, ${r.failed.length} failed, ${r.externalMissing.length} missing at other addresses.`);
console.log(r.ok ? `Backup complete: ${dir}` : "NOT complete. Read the lines above, then run the same command again; good files are not fetched twice.");
process.exit(r.ok ? 0 : 1);
