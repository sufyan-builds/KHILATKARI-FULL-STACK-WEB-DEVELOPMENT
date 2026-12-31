// Backup and restore of the media library. The first tests use a store in memory, so failures can be staged; the last one
// runs the real commands against real local R2 and D1 storage in a temporary folder.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { backup, readManifest, restore, safePath } from "../scripts/media-copy.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "kk-backup-"));
after(() => rmSync(temp, { recursive: true, force: true }));
let n = 0;
const folder = () => join(temp, `t${n++}`);
const migrations = readdirSync(join(root, "migrations")).sort().map((f) => readFileSync(join(root, "migrations", f), "utf8")).join("\n");

/** A database with the real migrations and a bucket that is a Map. */
function memoryStore() {
  const db = new DatabaseSync(":memory:");
  db.exec(migrations);
  const bucket = new Map();
  const s = {
    hasBucket: true, db, bucket, gets: 0, fail: () => false,
    query: async (sql) => db.prepare(sql).all().map((r) => ({ ...r })),
    exec: async (sql) => db.exec(sql),
    async get(key, to) {
      s.gets++;
      if (s.fail(key)) { writeFileSync(to, "half"); throw new Error("connection lost"); }
      if (!bucket.has(key)) return false;
      writeFileSync(to, bucket.get(key).bytes);
      return true;
    },
    async put(key, from, type) { bucket.set(key, { bytes: readFileSync(from), type }); },
    add(key, bytes, copies = {}, type = "image/jpeg") {
      bucket.set(key, { bytes, type });
      db.prepare("INSERT INTO media_assets (id, r2_key, content_type, size_bytes, original_name, created_at, variants) VALUES (?,?,?,?,?,?,?)")
        .run(`id-${key}`, key, type, bytes.length, `It's ${key}`, "2026-12-01T00:00:00.000Z", JSON.stringify(Object.keys(copies)));
      const row = db.prepare("INSERT INTO media_objects (r2_key, asset_key, size_bytes, state, created_at) VALUES (?,?,?,'stored','2026-12-01')");
      row.run(key, key, bytes.length);
      for (const [size, b] of Object.entries(copies)) { bucket.set(`variants/${key}/${size}`, { bytes: b, type: "image/webp" }); row.run(`variants/${key}/${size}`, key, b.length); }
    },
  };
  return s;
}
const webp = (size) => Buffer.concat([Buffer.from("RIFF0000WEBP"), randomBytes(size)]);
const A = "uploads/2026-12/a-1.jpg", B = "uploads/2026-12/b-2.jpg";
function library() {
  const s = memoryStore();
  s.add(A, randomBytes(5000), { w480: webp(100), max: webp(900) });
  s.add(B, randomBytes(3000));
  return s;
}
const contents = (s) => Object.fromEntries([...s.bucket].sort().map(([k, v]) => [k, [v.type, v.bytes.toString("base64")]]));
const entries = (s) => [s.db.prepare("SELECT * FROM media_assets ORDER BY id").all(), s.db.prepare("SELECT r2_key, asset_key, size_bytes, state FROM media_objects ORDER BY r2_key").all()].map((l) => l.map((r) => ({ ...r })));

test("a restore into empty storage gives back every byte, content type and entry", async () => {
  const from = library(), to = memoryStore(), dir = folder();
  const b = await backup(from, dir);
  assert.deepEqual([b.ok, b.saved, b.kept], [true, 4, 0]);
  assert.deepEqual(readFileSync(join(dir, "r2", A)), from.bucket.get(A).bytes); // the original, not the "max" copy
  const r = await restore(to, dir);
  assert.deepEqual([r.ok, r.uploaded], [true, 4]);
  assert.deepEqual(contents(to), contents(from));
  assert.deepEqual(entries(to), entries(from));
  const again = await restore(to, dir);
  assert.deepEqual([again.ok, again.uploaded, again.present], [true, 0, 4]);
});

test("an interrupted backup continues, and half a file is never kept", async () => {
  const s = library(), dir = folder();
  s.fail = (key) => key === B;
  const first = await backup(s, dir);
  assert.deepEqual([first.ok, first.failed], [false, [B]]);
  assert.equal(existsSync(join(dir, "r2", B)), false);
  assert.equal(readManifest(dir).complete, false);
  s.fail = () => false;
  s.gets = 0;
  const second = await backup(s, dir);
  assert.deepEqual([second.ok, second.saved, second.kept, s.gets], [true, 1, 3, 1]);
  assert.equal(readManifest(dir).complete, true);
});

test("a file damaged on this computer is noticed: fetched again by a backup, refused by a restore", async () => {
  const s = library(), dir = folder(), to = memoryStore();
  await backup(s, dir);
  writeFileSync(join(dir, "r2", B), randomBytes(3000)); // same size, other content
  const r = await restore(to, dir);
  assert.deepEqual([r.ok, r.damaged, to.bucket.has(B)], [false, [B], false]);
  assert.equal((await backup(s, dir)).saved, 1);
  assert.equal((await restore(to, dir)).ok, true);
  assert.deepEqual(contents(to), contents(s));
});

test("a file missing in storage is reported, and an earlier good copy is kept and can be restored", async () => {
  const s = library(), dir = folder(), never = folder();
  await backup(s, dir);
  const original = s.bucket.get(B).bytes;
  s.bucket.delete(B);
  const b = await backup(s, dir);
  assert.deepEqual([b.ok, b.missing], [true, []]); // intact copy here, nothing to fetch
  rmSync(join(dir, "r2", B));
  assert.deepEqual((await backup(s, dir)).missing, [B]);
  const without = await backup(s, never);
  assert.deepEqual([without.ok, without.missing], [false, [B]]);
  const to = memoryStore();
  const r = await restore(to, never);
  assert.deepEqual([r.ok, r.notInBackup, r.uploaded], [false, [B], 3]);
  assert.equal(to.db.prepare("SELECT COUNT(*) AS n FROM media_assets").get().n, 2); // the entry is kept, so the loss stays visible
  s.bucket.set(B, { bytes: original, type: "image/jpeg" });
  assert.equal((await backup(s, dir)).ok, true);
});

test("the manifest says complete only when every object is really in the backup", async () => {
  const copy = `variants/${A}/max`;
  for (const lost of [A, copy]) { // an original, and a smaller copy
    const s = library(), dir = folder();
    s.bucket.delete(lost);
    const b = await backup(s, dir);
    const m = readManifest(dir);
    assert.deepEqual([b.ok, m.complete, m.missing, m.objects.some((o) => o.key === lost)], [false, false, [lost], false]);
    assert.deepEqual((await backup(s, dir)).ok, false); // repeating it does not hide the loss
    assert.equal(readManifest(dir).complete, false);
    s.bucket.set(lost, { bytes: library().bucket.get(lost).bytes, type: "x" }); // same size, so it is accepted
    assert.equal((await backup(s, dir)).ok, true);
    assert.deepEqual([readManifest(dir).complete, readManifest(dir).missing], [true, []]);
  }
});

test("an object lost at the source and here is not listed as backed up, and an earlier 'complete' is withdrawn", async () => {
  const s = library(), dir = folder();
  await backup(s, dir);
  assert.equal(readManifest(dir).complete, true);
  s.bucket.delete(B);
  rmSync(join(dir, "r2", B));
  await backup(s, dir);
  const m = readManifest(dir);
  assert.deepEqual([m.complete, m.missing, m.objects.some((o) => o.key === B)], [false, [B], false]);
});

test("failed objects, refused names and switched off storage also make it incomplete, and a restore names what is not there", async () => {
  const s = library(), dir = folder(), off = folder();
  s.fail = (key) => key === B;
  s.add("uploads/2026-12/A-1.jpg", randomBytes(10)); // on Windows the same file name as A
  await backup(s, dir);
  const m = readManifest(dir);
  assert.equal(m.complete, false);
  assert.deepEqual(m.failed.length, 2);
  const r = await restore(memoryStore(), dir);
  assert.equal(r.ok, false);
  assert.deepEqual(r.notInBackup.sort(), [...m.failed].sort());

  const kept = folder(), t = library();
  await backup(t, kept);
  t.hasBucket = false; // every object fails now, but the good copies from before stay usable
  assert.deepEqual([(await backup(t, kept)).ok, readManifest(kept).complete], [false, false]);
  assert.equal((await restore(memoryStore(), kept)).uploaded, 4);

  s.hasBucket = false;
  assert.equal((await backup(s, off)).ok, false);
  assert.equal(readManifest(off).complete, false);
  const empty = memoryStore();
  empty.hasBucket = false; // R2 never used: nothing is required, so nothing is missing
  assert.equal((await backup(empty, folder())).ok, true);
});

test("a run that is stopped half-way leaves the manifest incomplete, and a restore from it says so", async () => {
  const s = library(), dir = folder();
  await backup(s, dir);
  s.add("uploads/2026-12/new-4.jpg", randomBytes(50));
  const query = s.query;
  s.query = (sql) => (sql.includes("homepage_content") ? Promise.reject(new Error("stopped")) : query(sql));
  await assert.rejects(backup(s, dir, { external: async () => true }), /stopped/);
  assert.equal(readManifest(dir).complete, false);
  rmSync(join(dir, "r2"), { recursive: true });
  const m = readManifest(dir);
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ ...m, objects: [] })); // stopped before the first file
  const r = await restore(memoryStore(), dir);
  assert.deepEqual([r.ok, r.notInBackup.length], [false, 5]);
});

test("files deleted from the library later stay in the backup folder", async () => {
  const s = library(), dir = folder();
  await backup(s, dir);
  s.db.exec(`DELETE FROM media_assets WHERE r2_key = '${B}'; DELETE FROM media_objects WHERE asset_key = '${B}'`);
  assert.equal((await backup(s, dir)).ok, true);
  assert.deepEqual(readManifest(dir).retired.map((o) => o.key), [B]);
  assert.equal(existsSync(join(dir, "r2", B)), true);
});

test("equal files under two names both survive; a different file already in storage is not overwritten", async () => {
  const s = library(), dir = folder(), to = memoryStore();
  s.add("uploads/2026-12/twin-3.jpg", s.bucket.get(B).bytes);
  await backup(s, dir);
  to.bucket.set(A, { bytes: Buffer.from("other"), type: "image/jpeg" });
  const r = await restore(to, dir);
  assert.deepEqual([r.ok, r.conflicts, to.bucket.get(A).bytes.toString()], [false, [A], "other"]);
  assert.deepEqual(to.bucket.get(B).bytes, to.bucket.get("uploads/2026-12/twin-3.jpg").bytes);
});

test("a page that uses a file outside the library is reported after a restore", async () => {
  const s = library(), dir = folder(), to = memoryStore();
  await backup(s, dir);
  to.db.exec("INSERT INTO homepage_content (key, content, updated_at) VALUES ('homepage_main', '{\"x\":\"/media/uploads/2026-12/lost-9.jpg\"}', 'x')");
  assert.deepEqual((await restore(to, dir)).brokenLinks, ["uploads/2026-12/lost-9.jpg"]);
});

test("files on other addresses are saved too; a known missing one does not spoil the result", async () => {
  const s = library(), dir = folder();
  const ok = "https://res.example/x/photo.jpg", known = "https://res.example/x/gone.mp4";
  s.db.prepare("INSERT INTO homepage_content (key, content, updated_at) VALUES ('homepage_main', ?, 'x')").run(JSON.stringify({ a: ok, b: known }));
  const external = async (url, to) => { if (url !== ok) return false; writeFileSync(to, "photo"); return true; };
  assert.equal((await backup(s, dir, { external })).ok, false);
  assert.equal(readManifest(dir).complete, false); // nobody has recorded this loss yet
  s.db.prepare("INSERT INTO media_issues (id, owner_type, owner_ref, url, note, recorded_at) VALUES ('1','product','x',?,'404','x')").run(known);
  const r = await backup(s, dir, { external });
  assert.deepEqual([r.ok, r.externalMissing.length], [true, 1]);
  assert.deepEqual([readManifest(dir).complete, readManifest(dir).externalMissing], [true, [{ url: known, known: true }]]); // accepted, but listed by name
  s.bucket.delete(B);
  rmSync(join(dir, "r2", B));
  assert.equal((await backup(s, dir, { external })).ok, false); // the exception never covers an R2 object
  assert.equal(readManifest(dir).complete, false);
  assert.equal(readFileSync(join(dir, readManifest(dir).external[0].file), "utf8"), "photo");
});

test("a key can never lead outside the backup folder", () => {
  for (const key of ["../x.jpg", "uploads/../../x", "/etc/x", "C:/x", "a\\b", "uploads//x", "nul", "uploads/aux.jpg", "x.", ""]) assert.throws(() => safePath(key), /Unsafe/);
  assert.equal(safePath(`variants/${A}/max`), `variants/${A}/max`);
});

test("the real commands with real local storage", { timeout: 600_000 }, async () => {
  const env = { ...process.env, CI: "1", WRANGLER_HIDE_BANNER: "true", WRANGLER_SEND_METRICS: "false" };
  const node = (...args) => promisify(execFile)(process.execPath, args, { cwd: root, env });
  const wrangler = (...args) => node("node_modules/wrangler/bin/wrangler.js", ...args);
  const one = join(temp, "state1"), two = join(temp, "state2"), dir = join(temp, "real");
  const original = randomBytes(300_000), copy = webp(2000);
  writeFileSync(join(temp, "o.jpg"), original);
  writeFileSync(join(temp, "c.webp"), copy);
  await Promise.all([one, two].map((state) => wrangler("d1", "migrations", "apply", "DB", "--local", "--persist-to", state)));
  await wrangler("r2", "object", "put", `khilatkari-media-local/${A}`, "--file", join(temp, "o.jpg"), "--content-type", "image/jpeg", "--local", "--persist-to", one);
  await wrangler("r2", "object", "put", `khilatkari-media-local/variants/${A}/max`, "--file", join(temp, "c.webp"), "--content-type", "image/webp", "--local", "--persist-to", one);
  await wrangler("d1", "execute", "DB", "--local", "--yes", "--persist-to", one, "--command",
    `INSERT INTO media_assets (id, r2_key, content_type, size_bytes, original_name, created_at, variants) VALUES ('a1','${A}','image/jpeg',300000,'It''s a photo.jpg','2026-12-01','["max"]');` +
    `INSERT INTO media_objects VALUES ('${A}','${A}',300000,'stored','','2026-12-01'),('variants/${A}/max','${A}',${copy.length},'stored','','2026-12-01');`);
  const script = (name, ...args) => node(`scripts/${name}`, ...args).then((r) => ({ ...r, status: 0 }), (e) => ({ status: e.code, stdout: e.stdout, stderr: e.stderr }));

  const b = await script("backup-media.mjs", "--local", "--persist-to", one, "--to", dir);
  assert.equal(b.status, 0, b.stdout + b.stderr);
  assert.deepEqual(readFileSync(join(dir, "r2", A)), original);
  const r = await script("restore-media.mjs", "--local", "--persist-to", two, "--from", dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  // a second backup, taken from the restored storage, must be identical
  const b2 = await script("backup-media.mjs", "--local", "--persist-to", two, "--to", `${dir}2`);
  assert.equal(b2.status, 0, b2.stdout + b2.stderr);
  const strip = ({ objects, assets }) => ({ objects, assets });
  assert.deepEqual(strip(readManifest(`${dir}2`)), strip(readManifest(dir)));
  assert.deepEqual(readFileSync(join(`${dir}2`, "r2", A)), original);
  assert.equal((await script("restore-media.mjs")).status, 2); // the target must be named
});
