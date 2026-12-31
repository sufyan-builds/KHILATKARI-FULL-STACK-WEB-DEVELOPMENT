// Backup and restore of the media library. Used by backup-media.mjs and restore-media.mjs; tested by test/backup.node.mjs.
//
// A backup folder holds:  r2/<object key>   the exact bytes of every object, originals and smaller copies
//                         external/<name>   files the site shows from other addresses (Cloudinary)
//                         manifest.json     size, SHA-256 and content type of each file, and the library entries
// Files are read with your own Cloudflare login, never through a public address: the website answers with the resized
// copy of a photo, not with the original.
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("..", import.meta.url));
const COPY_UPPER_BOUND = 5242880; // migration 0004 counts older copies with this size until the first reconciliation

export async function sha256(file) {
  const h = createHash("sha256");
  for await (const part of createReadStream(file)) h.update(part);
  return h.digest("hex");
}

/** Keys become file paths, so anything that could leave the backup folder or that Windows would rename is refused. */
export function safePath(key) {
  const ok = /^[A-Za-z0-9._/-]{1,400}$/.test(key) && key.split("/").every((p) => p && !p.startsWith(".") && !p.endsWith(".") && !p.endsWith(".part") && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p));
  if (!ok) throw new Error(`Unsafe file name: ${JSON.stringify(key)}`);
  return key;
}

async function inParallel(items, n, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: n }, async () => { while (queue.length) await work(queue.shift()); }));
}

function writeJson(file, value) {
  writeFileSync(`${file}.part`, JSON.stringify(value, null, 1));
  renameSync(`${file}.part`, file); // a stop in the middle of writing leaves the old file intact
}
export function readManifest(dir) {
  const file = join(dir, "manifest.json");
  if (!existsSync(file)) return null;
  const m = JSON.parse(readFileSync(file, "utf8"));
  if (m.version !== 1) throw new Error(`${file} has an unknown version.`);
  return m;
}

const copyType = (file) => {
  const b = readFileSync(file).subarray(0, 12);
  return b.toString("latin1", 0, 4) === "RIFF" ? "image/webp" : b[0] === 0xff ? "image/jpeg" : b[0] === 0x89 ? "image/png" : "application/octet-stream";
};
const intact = async (file, e) => existsSync(file) && statSync(file).size === e.size && (await sha256(file)) === e.sha256;

/** Fetches into <file>.part and renames only a complete file, so an interrupted download is never mistaken for a good one. */
async function fetchTo(file, get, expected) {
  mkdirSync(dirname(file), { recursive: true });
  const part = `${file}.part`;
  try {
    if (!(await get(part))) return null;
    const size = statSync(part).size;
    if (expected && size !== expected) throw new Error(`has ${size} bytes instead of ${expected}`);
    const entry = { size, sha256: await sha256(part) };
    renameSync(part, file);
    return entry;
  } finally {
    rmSync(part, { force: true });
  }
}

const ASSET_COLUMNS = ["id", "r2_key", "content_type", "size_bytes", "original_name", "uploaded_by", "created_at", "variants", "trashed_at"];
const PAGES = `SELECT url AS text FROM product_media UNION ALL SELECT cover_image FROM categories WHERE cover_image IS NOT NULL UNION ALL SELECT content FROM homepage_content`;

/** What the database says should exist. */
async function expectedObjects(store) {
  const assets = await store.query(`SELECT ${ASSET_COLUMNS.join(", ")} FROM media_assets ORDER BY r2_key`);
  const rows = await store.query("SELECT r2_key, asset_key, size_bytes FROM media_objects WHERE state = 'stored' ORDER BY r2_key");
  const objects = new Map();
  for (const r of rows) objects.set(r.r2_key, { key: r.r2_key, assetKey: r.asset_key, expect: r.r2_key !== r.asset_key && r.size_bytes === COPY_UPPER_BOUND ? 0 : r.size_bytes });
  for (const a of assets) {
    objects.set(a.r2_key, { key: a.r2_key, assetKey: a.r2_key, expect: a.size_bytes, type: a.content_type });
    for (const size of JSON.parse(a.variants)) {
      const key = `variants/${a.r2_key}/${size}`;
      if (!objects.has(key)) objects.set(key, { key, assetKey: a.r2_key, expect: 0 });
    }
  }
  return { assets, objects: [...objects.values()] };
}

/**
 * Copies the library into `dir`. Run it again at any time: good files are kept, damaged or unfinished ones are fetched again.
 * A good copy is never given up because the source lost the file; it stays in the manifest, marked `missingAtSource`.
 */
export async function backup(store, dir, { say = () => {}, external, parallel = store.parallel ?? 4 } = {}) {
  mkdirSync(dir, { recursive: true });
  const before = readManifest(dir);
  const old = new Map([...(before?.objects ?? []), ...(before?.retired ?? [])].map((o) => [o.key, o]));
  const { assets, objects } = await expectedObjects(store);
  const done = new Map();
  const result = { saved: 0, kept: 0, missing: [], failed: [] };
  const wanted = new Set(objects.map((o) => o.key));
  const file = join(dir, "manifest.json");
  const externalMissing = [];
  // Complete means: every original and every copy the database lists is in this folder. While the run goes on it is false.
  // The one accepted gap is a file at another address whose loss is recorded in media_issues; it is listed in externalMissing.
  const isComplete = () => done.size === objects.length && !result.missing.length && !result.failed.length && externalMissing.every((e) => e.known);
  const manifest = (finished) => ({
    version: 1, complete: finished && isComplete(), updatedAt: new Date().toISOString(), assets,
    objects: [...done.values(), ...(finished ? [] : [...old.values()].filter((o) => wanted.has(o.key) && !done.has(o.key)))].sort((a, b) => (a.key < b.key ? -1 : 1)),
    retired: [...old.values()].filter((o) => !wanted.has(o.key)), // deleted from the library since an earlier backup; the files are kept
    missing: result.missing, failed: result.failed, external: before?.external ?? [], externalMissing,
  });
  writeJson(file, manifest(false)); // a run that is stopped must not leave an older "complete" behind

  const lower = new Map();
  await inParallel(objects, parallel, async (o) => {
    try {
      if (!store.hasBucket) throw new Error("R2 is not switched on in wrangler.jsonc, so this file cannot be read");
      const path = join(dir, "r2", safePath(o.key));
      const twin = lower.get(o.key.toLowerCase());
      if (twin) throw new Error(`differs from ${twin} only in upper and lower case`);
      lower.set(o.key.toLowerCase(), o.key);
      const prev = old.get(o.key);
      if (prev && (!o.expect || prev.size === o.expect) && (await intact(path, prev))) {
        done.set(o.key, { ...prev, missingAtSource: undefined });
        result.kept++;
        return;
      }
      const got = await fetchTo(path, (to) => store.get(o.key, to), o.expect);
      if (!got) {
        result.missing.push(o.key);
        if (prev && (await intact(path, prev))) done.set(o.key, { ...prev, missingAtSource: true });
        return say(`MISSING in storage: ${o.key}`);
      }
      done.set(o.key, { key: o.key, assetKey: o.assetKey, ...got, contentType: o.type ?? copyType(path) });
      result.saved++;
      writeJson(file, manifest(false)); // so an interrupted run continues here
      say(`saved ${o.key}`);
    } catch (e) {
      result.failed.push(o.key);
      const prev = old.get(o.key);
      if (prev && (await intact(join(dir, "r2", safePath(o.key)), prev))) done.set(o.key, prev); // an earlier good copy stays restorable
      say(`FAILED ${o.key}: ${e.message}`);
    }
  });

  // Files on other addresses.
  const list = external ? await store.query(PAGES) : [];
  const urls = [...new Set(list.flatMap((r) => [...String(r.text).matchAll(/https?:\/\/[^"\\\s]+\.(?:jpe?g|png|webp|avif|gif|heic|heif|mp4|webm|mov|ogg)(?:\?[^"\\\s]*)?/gi)].map((m) => m[0])))];
  const known = new Set(external ? (await store.query("SELECT url FROM media_issues WHERE status = 'unresolved'")).map((r) => r.url) : []);
  const ext = new Map((before?.external ?? []).map((e) => [e.url, e]));
  await inParallel(urls, parallel, async (url) => {
    const name = `${createHash("sha256").update(url).digest("hex").slice(0, 10)}-${url.replace(/\?.*/, "").split("/").pop().replace(/[^\w.-]+/g, "_").slice(-80)}`;
    const path = join(dir, "external", name);
    try {
      if (ext.has(url) && (await intact(path, ext.get(url)))) return void result.kept++;
      const got = await fetchTo(path, (to) => external(url, to));
      if (!got) throw new Error("not found");
      ext.set(url, { url, file: `external/${name}`, ...got });
      result.saved++;
    } catch (e) {
      externalMissing.push({ url, known: known.has(url) });
      say(`${known.has(url) ? "Still missing (recorded in media_issues)" : "FAILED"} ${url}: ${e.message}`);
    }
  });

  writeJson(file, { ...manifest(true), external: [...ext.values()] });
  return { ...result, externalMissing, total: objects.length + urls.length, ok: isComplete() };
}

const sqlText = (v) => (v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);

/** The statements that put library entries and the storage count back. Entries that exist are left as they are. */
export function restoreSql(manifest, objects) {
  const now = new Date().toISOString();
  return [
    ...manifest.assets.map((a) => `INSERT INTO media_assets (${ASSET_COLUMNS.join(", ")}) VALUES (${ASSET_COLUMNS.map((c) =>
      c === "uploaded_by" ? `(SELECT id FROM admins WHERE id = ${sqlText(a[c])})` : sqlText(a[c])).join(", ")}) ON CONFLICT DO NOTHING;`),
    ...objects.map((o) => `INSERT INTO media_objects (r2_key, asset_key, size_bytes, state, created_at) VALUES (${sqlText(o.key)}, ${sqlText(o.assetKey)}, ${o.size}, 'stored', ${sqlText(now)}) ` +
      "ON CONFLICT(r2_key) DO UPDATE SET size_bytes = excluded.size_bytes, state = 'stored';"),
  ].join("\n") + "\n";
}

/**
 * Puts a backup into a bucket and database. It never overwrites: an object that already exists with other content is reported.
 * Every uploaded object is read back and compared. Can be repeated after an interruption.
 */
export async function restore(store, dir, { say = () => {}, parallel = store.parallel ?? 4 } = {}) {
  const manifest = readManifest(dir);
  if (!manifest) throw new Error(`There is no manifest.json in ${dir}`);
  // Everything the backup should hold but does not, also when it was stopped before it could write that down itself.
  const held = new Set(manifest.objects.map((o) => o.key));
  const listed = manifest.assets.flatMap((a) => [a.r2_key, ...JSON.parse(a.variants).map((size) => `variants/${a.r2_key}/${size}`)]);
  const notInBackup = [...new Set([...manifest.missing, ...(manifest.failed ?? []), ...listed])].filter((k) => !held.has(k));
  const result = { uploaded: 0, present: 0, damaged: [], conflicts: [], failed: [], notInBackup };
  const good = [];
  await inParallel(manifest.objects, parallel, async (o) => {
    const check = join(dir, ".check", safePath(o.key));
    try {
      const path = join(dir, "r2", safePath(o.key));
      if (!(await intact(path, o))) { result.damaged.push(o.key); return say(`DAMAGED in the backup: ${o.key}`); }
      const there = await fetchTo(check, (to) => store.get(o.key, to));
      if (there && there.sha256 !== o.sha256) { result.conflicts.push(o.key); return say(`NOT TOUCHED, different file already there: ${o.key}`); }
      if (there) result.present++;
      else {
        await store.put(o.key, path, o.contentType);
        const back = await fetchTo(check, (to) => store.get(o.key, to));
        if (back?.sha256 !== o.sha256) throw new Error("reading it back gave different content");
        result.uploaded++;
        say(`restored ${o.key}`);
      }
      good.push(o);
    } catch (e) {
      result.failed.push(o.key);
      say(`FAILED ${o.key}: ${e.message}`);
    } finally {
      rmSync(check, { force: true });
    }
  });
  rmSync(join(dir, ".check"), { recursive: true, force: true });
  if (manifest.assets.length + good.length) await store.exec(restoreSql(manifest, good));

  // Does the database now describe what the backup describes?
  const { assets, objects } = await expectedObjects(store);
  const now = new Map(assets.map((a) => [a.r2_key, a]));
  const counted = new Set(objects.map((o) => o.key));
  result.entriesWrong = manifest.assets.filter((a) => ["id", "content_type", "size_bytes", "original_name", "created_at"].some((c) => (now.get(a.r2_key) ?? {})[c] !== a[c])).map((a) => a.r2_key);
  result.notCounted = good.filter((o) => !counted.has(o.key)).map((o) => o.key);
  const pages = (await store.query(PAGES)).map((r) => String(r.text)).join("\n");
  result.brokenLinks = [...new Set([...pages.matchAll(/\/media\/(uploads\/[A-Za-z0-9._/-]+)/g)].map((m) => m[1]))].filter((k) => !now.has(k));
  result.ok = ["damaged", "conflicts", "failed", "notInBackup", "entriesWrong", "notCounted", "brokenLinks"].every((k) => !result[k].length);
  return result;
}

/** The real thing: Cloudflare (or the local copy) through wrangler, with the login wrangler already has. */
export async function wranglerStore({ remote, persistTo }) {
  const { unstable_readConfig } = await import("wrangler");
  const bucket = unstable_readConfig({ config: join(root, "wrangler.jsonc"), ...(remote ? { env: "production" } : {}) }).r2_buckets?.[0]?.bucket_name;
  const where = remote ? ["--remote", "--env", "production"] : ["--local", ...(persistTo ? ["--persist-to", persistTo] : [])];
  const run = (...args) => promisify(execFile)(process.execPath, ["node_modules/wrangler/bin/wrangler.js", ...args, ...where], {
    cwd: root, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, CI: "1", NO_COLOR: "1", WRANGLER_HIDE_BANNER: "true", WRANGLER_SEND_METRICS: "false" },
  });
  const reason = (e) => new Error((`${e.stderr ?? ""}\n${e.stdout ?? ""}`.replace(/\x1b\[[\d;]*m/g, "").match(/ERROR\]?\s*([^\n]+)/)?.[1] ?? e.message.split("\n").slice(0, 2).join(" ")).slice(0, 300));
  return {
    hasBucket: !!bucket,
    parallel: remote ? 4 : 1, // the local copy is one SQLite file, which two programs cannot open for writing at once
    async query(sql) {
      const { stdout } = await run("d1", "execute", "DB", "--json", "--command", sql).catch((e) => { throw reason(e); });
      return JSON.parse(stdout.slice(stdout.indexOf("[")))[0].results;
    },
    async exec(sql) {
      const file = join(root, ".wrangler", `restore-${process.pid}.sql`);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, sql);
      try { await run("d1", "execute", "DB", "--yes", "--file", file).catch((e) => { throw reason(e); }); } finally { rmSync(file, { force: true }); }
    },
    async get(key, to) {
      try {
        await run("r2", "object", "get", `${bucket}/${key}`, "--file", to);
        return true;
      } catch (e) {
        if (/specified key does not exist/i.test(`${e.stderr}${e.stdout}`)) return false; // anything else is a failure, not a missing file
        throw reason(e);
      }
    },
    put: (key, from, type) => run("r2", "object", "put", `${bucket}/${key}`, "--file", from, "--content-type", type).catch((e) => { throw reason(e); }),
  };
}
