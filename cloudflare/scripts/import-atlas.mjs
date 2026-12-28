// Converts a folder of mongoexport files into one SQL file for D1. Works on local files only: it opens no
// connection to Atlas or Cloudflare. See docs/MIGRATION.md.
// Usage: node scripts/import-atlas.mjs atlas-export
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { convert, parseExport } from "./atlas-convert.mjs";

const dir = process.argv[2];
if (!dir) { console.error("Usage: node scripts/import-atlas.mjs <folder with the exported .json files>"); process.exit(2); }
const read = (name) => {
  const file = join(dir, `${name}.json`);
  if (!existsSync(file)) { console.error(`Missing ${file}`); process.exit(2); }
  return parseExport(readFileSync(file, "utf8"));
};
const source = {
  categories: read("categories"), products: read("products"), appointments: read("appointments"), homepage: read("homepage_content"),
};
const { sql, counts, warnings, blockers } = convert(source);

console.log("Read:   ", Object.entries(source).map(([k, v]) => `${v.length} ${k}`).join(", "));
console.log("Written:", Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", "));
for (const w of warnings) console.log("  note:   ", w);
for (const b of blockers) console.log("  BLOCKER:", b);
if (blockers.length) { console.error("\nNothing written. Correct these in the export (not in Atlas) and run again."); process.exit(1); }
const out = join(dir, "import.sql");
writeFileSync(out, sql);
console.log(`\n${out} is ready. After importing it, this query must return the "Written" numbers:`);
console.log("SELECT " + Object.keys(counts).map((t) => `(SELECT COUNT(*) FROM ${t}) AS ${t}`).join(", ") + ";");
