// Downloads a copy of every photo and video the site shows (Cloudinary, built-in images and R2) into backups/media/.
// It only reads, and skips files it already has. Usage: npm run backup:media -- <site address> [--list]
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const site = (process.argv[2] ?? "").replace(/\/$/, "");
if (!/^https?:\/\//.test(site)) { console.error("Give the site address, for example http://localhost:8787"); process.exit(2); }
const dir = fileURLToPath(new URL("../backups/media/", import.meta.url));
const api = async (path) => (await (await fetch(site + path)).json()).data;
const first = await api("/api/products?limit=100");
const products = [...first.products];
for (let page = 2; page <= first.pages; page++) products.push(...(await api(`/api/products?limit=100&page=${page}`)).products);
const text = JSON.stringify([products, await api("/api/categories"), await api("/api/homepage")]);
const urls = [...new Set([...text.matchAll(/"((?:https?:\/\/|\/(?:media|images)\/)[^"\\]+\.(?:jpe?g|png|webp|avif|gif|heic|heif|mp4|webm|mov|ogg)(?:\?[^"\\]*)?)"/gi)].map((m) => m[1]))];
let saved = 0, had = 0, bad = 0;
if (!process.argv.includes("--list")) mkdirSync(dir, { recursive: true });
for (const url of urls) {
  if (process.argv.includes("--list")) { console.log(url); continue; }
  const name = url.replace(/^https?:\/\//, "").replace(/\?.*/, "").replace(/[^\w.-]+/g, "_").slice(-150);
  if (existsSync(dir + name)) { had++; continue; }
  const r = await fetch(new URL(url, site));
  if (!r.ok) { bad++; console.log(`MISSING ${r.status} ${url}`); continue; }
  writeFileSync(dir + name, Buffer.from(await r.arrayBuffer()));
  saved++;
}
console.log(`${urls.length} files used by the site: ${saved} saved, ${had} already here, ${bad} missing at the source.`);
