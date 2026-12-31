// Accounting for the bucket. Table media_objects has one row per stored object, originals and smaller copies alike.
//
//   1. reserve: one SQL statement checks the limit and writes a 'pending' row. D1 runs statements one after the other,
//      so uploads at the same moment cannot both take the last free space.
//   2. the object is written to R2.
//   3. confirm: the row becomes 'stored' together with the library entry, in one transaction.
//
// If a step fails the object is deleted first and its row second. If that is not possible either (the Worker was stopped),
// the row stays: the space remains counted, and sweep() removes both later. This is a limit of this application, not a
// billing cap: Cloudflare counts what is really in the account (docs/PRODUCTION.md, "Storage limit").
import { type Env, HttpError, nowIso, uid } from "./lib";
import { rateLimit } from "./security";

const HOUR = 3600_000;
const ABANDONED = 6 * HOUR; // far longer than any upload can take
export const SIZES = ["w480", "w960", "w1600", "max"] as const;
export const variantKey = (key: string, size: string) => `variants/${key}/${size}`;
export const maxStored = (env: Env) => (Number(env.MEDIA_MAX_GB) > 0 ? Number(env.MEDIA_MAX_GB) : 7) * 1e9;
export function requireStorage(env: Env) {
  if (!env.MEDIA) throw new HttpError(409, "Photo and video storage is not switched on for this website yet.");
}
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const log = (at: string, e: unknown) => console.error(JSON.stringify({ level: "error", at, message: e instanceof Error ? e.message : String(e) }));

export interface Claim { key: string; claim: string }

/**
 * Sets space aside for one object. Throws 409 when the limit would be passed. Returns null when this object is already
 * stored, which happens only for copies: a copy never changes, so sending it again needs no work.
 */
export async function reserve(env: Env, key: string, assetKey: string, size: number): Promise<Claim | null> {
  const claim = uid();
  const row = await env.DB.prepare(
    `INSERT INTO media_objects (r2_key, asset_key, size_bytes, state, claim, created_at)
       SELECT ?1, ?2, ?3, 'pending', ?4, ?5 WHERE (SELECT COALESCE(SUM(size_bytes), 0) FROM media_objects) + ?3 <= ?6
     ON CONFLICT(r2_key) DO UPDATE SET claim = excluded.claim, created_at = excluded.created_at, size_bytes = MAX(size_bytes, excluded.size_bytes)
       WHERE state = 'pending' AND created_at < ?7
     RETURNING claim`,
  ).bind(key, assetKey, size, claim, nowIso(), maxStored(env), ago(2 * 60_000)).first();
  if (row) return { key, claim };
  const held = await env.DB.prepare("SELECT state FROM media_objects WHERE r2_key = ?").bind(key).first<{ state: string }>();
  if (held?.state === "stored") return null;
  if (held) throw new HttpError(409, "This file is already being saved. Please try again in a few minutes.");
  throw new HttpError(409, `Storage is full (limit ${maxStored(env) / 1e9} GB, set to stay free of charge). Remove files you no longer need first.`);
}

/** Runs `also` and marks the object as stored, together or not at all. False: the claim is no longer valid. */
export async function confirm(env: Env, c: Claim, also: D1PreparedStatement): Promise<boolean> {
  const [done] = await env.DB.batch([
    env.DB.prepare("UPDATE media_objects SET state = 'stored' WHERE r2_key = ? AND claim = ? AND state = 'pending' RETURNING r2_key").bind(c.key, c.claim),
    also,
  ]);
  return done.results.length === 1;
}

/** Undoes a reservation: object first, row second, so nothing is ever stored without a row. Never throws. */
export async function release(env: Env, c: Claim) {
  try {
    const mine = await env.DB.prepare("SELECT 1 FROM media_objects WHERE r2_key = ? AND claim = ? AND state = 'pending'").bind(c.key, c.claim).first();
    if (!mine) return;
    await env.MEDIA.delete(c.key);
    await env.DB.prepare("DELETE FROM media_objects WHERE r2_key = ? AND claim = ? AND state = 'pending'").bind(c.key, c.claim).run();
  } catch (e) {
    log("storage.release", e); // the pending row stays, so the space stays counted and sweep() tries again
  }
}

/** Was this object recorded after all? A database answer can get lost after the change was made. */
export async function isStored(env: Env, key: string): Promise<boolean> {
  return !!(await env.DB.prepare("SELECT 1 FROM media_objects WHERE r2_key = ? AND state = 'stored'").bind(key).first());
}

/** Removes uploads that were cut off. Few per call: the Free plan allows 50 database queries per request. */
export async function sweep(env: Env) {
  const old = await env.DB.prepare("SELECT r2_key AS key, claim FROM media_objects WHERE state = 'pending' AND created_at < ? ORDER BY created_at LIMIT 5")
    .bind(ago(ABANDONED)).all<Claim>();
  for (const c of old.results) await release(env, c);
}

/** Before an upload: clean up, and once a day compare the table with the bucket. Trouble here must not stop the upload. */
export async function upkeep(env: Env, types: (key: string) => string | null, referenced: () => Promise<Set<string>>) {
  try {
    await sweep(env);
    await rateLimit(env, "media:reconcile", 1, 86_400);
    await reconcile(env, types, referenced);
  } catch (e) {
    if (!(e instanceof HttpError && e.status === 429)) log("storage.upkeep", e);
  }
}

interface ObjectRow { r2_key: string; asset_key: string; size_bytes: number; state: string; created_at: string }
interface Stored { key: string; owner: string; size: number; uploaded: string }

async function compare(env: Env) {
  requireStorage(env);
  const startedAt = nowIso();
  // The tables are read before the bucket. An upload that starts later therefore cannot look like a lost file.
  const [rows, assets] = await env.DB.batch<any>([
    env.DB.prepare("SELECT r2_key, asset_key, size_bytes, state, created_at FROM media_objects"),
    env.DB.prepare("SELECT r2_key, original_name FROM media_assets"),
  ]);
  const ledger = new Map((rows.results as ObjectRow[]).map((r) => [r.r2_key, r]));
  const library = new Map((assets.results as { r2_key: string; original_name: string | null }[]).map((a) => [a.r2_key, a.original_name]));
  const stored = new Map<string, Stored>();
  let cursor: string | undefined;
  do {
    const page: R2Objects = await env.MEDIA.list({ cursor });
    for (const o of page.objects) {
      const owner = o.key.startsWith("variants/") ? o.key.slice("variants/".length, o.key.lastIndexOf("/")) : o.key;
      stored.set(o.key, { key: o.key, owner, size: o.size, uploaded: o.uploaded.toISOString() });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);

  const all = [...stored.values()];
  const settled = all.filter((o) => ledger.get(o.key)?.state !== "pending"); // leave running uploads alone
  return {
    startedAt, ledger, library, stored, all,
    unrecorded: settled.filter((o) => !ledger.has(o.key)),
    wrongSize: settled.filter((o) => ledger.has(o.key) && ledger.get(o.key)!.size_bytes !== o.size),
    ownerless: settled.filter((o) => !library.has(o.owner)),
    gone: [...ledger.values()].filter((r) => r.state === "stored" && !stored.has(r.r2_key)),
  };
}

/** Compares the tables with what is really in the bucket. Changes nothing. */
export async function checkStorage(env: Env, types: (key: string) => string | null) {
  const c = await compare(env);
  const sum = (sizes: number[]) => sizes.reduce((a, b) => a + b, 0);
  return {
    objects: c.all.length,
    bytes: sum(c.all.map((o) => o.size)),
    countedBytes: sum([...c.ledger.values()].map((r) => r.size_bytes)),
    limitBytes: maxStored(env),
    unfinished: [...c.ledger.values()].filter((r) => r.state === "pending").length,
    // stored, but not counted
    unrecorded: c.unrecorded.slice(0, 200).map((o) => ({ key: o.key, sizeBytes: o.size })),
    // in the library, but the file is gone. Nothing can repair this except a backup, so the entry is kept and reported.
    missing: [...c.library].filter(([key]) => !c.stored.has(key)).slice(0, 200).map(([key, name]) => ({ key, name })),
    // copies whose original is neither stored nor in the library
    leftover: c.ownerless.filter((o) => o.key !== o.owner && !c.stored.has(o.owner)).length,
    repairable: c.unrecorded.length + c.wrongSize.length + c.gone.length + c.ownerless.filter((o) => c.ledger.has(o.key) && o.key === o.owner && types(o.key)).length,
  };
}

/**
 * Makes the tables agree with the bucket: counts every object, puts lost originals back into the library, corrects sizes and
 * drops rows without an object. It deletes a stored file in one case only: a copy without an original that no page uses,
 * and only while permanent deletion is switched on.
 * Each statement handles many files (json_each), because the Free plan allows 50 database queries per request.
 */
export async function reconcile(env: Env, types: (key: string) => string | null, referenced: () => Promise<Set<string>>) {
  const c = await compare(env);
  const adopt = c.ownerless.filter((o) => o.key === o.owner && types(o.key)).map((o) => ({ ...o, id: uid(), type: types(o.key) }));
  const known = new Set([...c.library.keys(), ...adopt.map((o) => o.key)]);
  const isCopy = (o: Stored) => o.key !== o.owner && known.has(o.owner) && (SIZES as readonly string[]).includes(o.key.slice(o.key.lastIndexOf("/") + 1));
  const count = [...new Set([...c.unrecorded, ...c.wrongSize, ...adopt])];
  const copies = c.all.filter((o) => isCopy(o) && c.ledger.get(o.key)?.state !== "pending");

  const work: D1PreparedStatement[] = [];
  const each = (items: unknown[], ...sql: string[]) => {
    for (let i = 0; i < items.length; i += 1000) {
      const json = JSON.stringify(items.slice(i, i + 1000));
      for (const s of sql) work.push(env.DB.prepare(s).bind(...(s.includes("?2") ? [json, c.startedAt] : [json])));
    }
  };
  each(adopt, `INSERT INTO media_assets (id, r2_key, content_type, size_bytes, original_name, created_at)
    SELECT j.value ->> 'id', j.value ->> 'key', j.value ->> 'type', j.value ->> 'size', NULL, j.value ->> 'uploaded' FROM json_each(?1) j WHERE true
    ON CONFLICT(r2_key) DO NOTHING`);
  each(count, `INSERT INTO media_objects (r2_key, asset_key, size_bytes, state, created_at)
    SELECT j.value ->> 'key', j.value ->> 'owner', MAX(1, j.value ->> 'size'), 'stored', j.value ->> 'uploaded' FROM json_each(?1) j WHERE true
    ON CONFLICT(r2_key) DO UPDATE SET size_bytes = excluded.size_bytes WHERE state = 'stored'`);
  each(c.gone.map((r) => r.r2_key), "DELETE FROM media_objects WHERE state = 'stored' AND created_at < ?2 AND r2_key IN (SELECT value FROM json_each(?1))");
  // The list of copies in the library follows from the counted copies.
  if (count.some((o) => o.key !== o.owner) || c.gone.length || (adopt.length && copies.length)) {
    work.push(env.DB.prepare(
      `UPDATE media_assets SET variants = (SELECT json_group_array(substr(o.r2_key, length('variants/' || media_assets.r2_key || '/') + 1))
         FROM media_objects o WHERE o.asset_key = media_assets.r2_key AND o.r2_key <> o.asset_key AND o.state = 'stored')`,
    ));
  }
  if (work.length) await env.DB.batch(work);

  const leftover = c.ownerless.filter((o) => o.key !== o.owner && !c.stored.has(o.owner));
  let removed = 0;
  if (leftover.length && env.MEDIA_PURGE_ENABLED === "true") {
    const used = await referenced(); // a page may still show the copy although its original is lost
    const drop = leftover.filter((o) => !used.has(o.owner)).slice(0, 1000).map((o) => o.key);
    if (drop.length) {
      await env.MEDIA.delete(drop);
      await env.DB.prepare("DELETE FROM media_objects WHERE r2_key IN (SELECT value FROM json_each(?))").bind(JSON.stringify(drop)).run();
      removed = drop.length;
    }
  }
  return { counted: c.unrecorded.length, corrected: c.wrongSize.length, returned: adopt.length, cleared: c.gone.length, removed };
}
