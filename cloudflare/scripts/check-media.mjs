// Read-only: sends HEAD requests to every media URL in the seed snapshot and prints the status.
// Usage: node scripts/check-media.mjs
import { readFileSync } from "node:fs";
const raw = readFileSync(new URL("../seed/public-snapshot.json", import.meta.url), "utf8");
const urls = [...new Set(raw.match(/https:\/\/res\.cloudinary\.com\/[^"\\]+/g) || [])];
let bad = 0;
for (const u of urls) {
  const r = await fetch(u, { method: "HEAD" }).catch((e) => ({ status: String(e), headers: new Headers() }));
  if (r.status !== 200) bad++;
  console.log(r.status, r.headers.get("content-length") ?? "-", r.headers.get("x-cld-error") ?? "", u);
}
console.log(`${urls.length} unique Cloudinary URLs, ${bad} not returning 200`);
