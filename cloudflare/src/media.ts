// Media: admin upload into R2, public delivery from R2. No storage credential ever reaches the browser;
// the bucket is private and only reachable through this Worker's binding.
import { Env, HttpError, nowIso, parseJson, uid } from "./lib";
import { getSession } from "./security";
import { type Claim, SIZES, checkStorage, confirm, isStored, reconcile, release, requireStorage, reserve, upkeep, variantKey } from "./storage";

const MB = 1024 * 1024;
export const MAX_IMAGE = 15 * MB;
export const MAX_VIDEO = 50 * MB;

// The stored content type comes from this table, never from the client.
const TYPES: Record<string, { mime: string; video?: true }> = {
  jpg: { mime: "image/jpeg" }, jpeg: { mime: "image/jpeg" }, png: { mime: "image/png" }, webp: { mime: "image/webp" },
  avif: { mime: "image/avif" }, gif: { mime: "image/gif" }, heic: { mime: "image/heic" }, heif: { mime: "image/heif" },
  mp4: { mime: "video/mp4", video: true }, webm: { mime: "video/webm", video: true },
  mov: { mime: "video/quicktime", video: true }, ogg: { mime: "video/ogg", video: true },
};

export function signatureMatches(b: Uint8Array, ext: string): boolean {
  const s = (from: number, to: number) => String.fromCharCode(...b.slice(from, to));
  const brand = (...names: string[]) => s(4, 8) === "ftyp" && names.some((n) => s(8, 32).includes(n));
  switch (ext) {
    case "jpg": case "jpeg": return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case "png": return s(0, 8) === "\x89PNG\r\n\x1a\n";
    case "gif": return s(0, 6) === "GIF87a" || s(0, 6) === "GIF89a";
    case "webp": return s(0, 4) === "RIFF" && s(8, 12) === "WEBP";
    case "avif": return brand("avif", "avis", "mif1");
    case "heic": case "heif": return brand("heic", "heix", "mif1", "msf1");
    case "mp4": case "mov": return ["ftyp", "moov", "mdat", "wide", "free", "skip"].includes(s(4, 8));
    case "webm": return b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
    case "ogg": return s(0, 4) === "OggS";
    default: return false;
  }
}

function safeKey(name: string, ext: string): string {
  const stem = name.split(/[\\/]/).pop()!.replace(/\.[^.]*$/, "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "")
    .toLowerCase().slice(0, 40) || "file";
  return `uploads/${nowIso().slice(0, 7)}/${stem}-${uid().replace(/-/g, "").slice(0, 16)}.${ext}`;
}

/**
 * Streams the raw request body straight into R2. Nothing is buffered or parsed in the Worker, so a 50 MB video
 * costs almost no CPU time or memory (Workers Free: 10 ms CPU, 128 MB). The file signature is checked on the
 * stored object; a file that lies about its type is deleted before its URL is ever returned.
 * Space is set aside before the first byte is stored, see src/storage.ts.
 */
export async function handleUpload(env: Env, req: Request, name: string, adminId: string): Promise<string> {
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] || "").toLowerCase();
  const type = TYPES[ext];
  if (!type) throw new HttpError(400, `File '${name.slice(0, 100)}' has unsupported format.`);
  const lengthHeader = req.headers.get("content-length");
  if (lengthHeader === null) throw new HttpError(411, "Content-Length required");
  const size = Number(lengthHeader);
  if (!size || !req.body) throw new HttpError(400, `File '${name}' is empty.`);
  if (size > (type.video ? MAX_VIDEO : MAX_IMAGE)) {
    throw new HttpError(413, `File '${name}' exceeds the maximum permitted size of ${type.video ? "50MB" : "15MB"}.`);
  }
  requireStorage(env);
  await upkeep(env, typeOf, async () => new Set((await references(env)).keys()));
  const key = safeKey(name, ext);
  const claim = (await reserve(env, key, key, size))!; // the key is new, so it cannot be stored already
  try {
    const stored = await env.MEDIA.put(key, req.body, { httpMetadata: { contentType: type.mime } });
    if (stored.size !== size) throw new HttpError(400, "Upload was incomplete. Please try again.");
    const head = await env.MEDIA.get(key, { range: { offset: 0, length: Math.min(64, size) } });
    if (!head || !signatureMatches(new Uint8Array(await head.arrayBuffer()), ext)) {
      throw new HttpError(400, `File signature does not match the claimed .${ext.toUpperCase()} format for '${name}'.`);
    }
  } catch (e) {
    await release(env, claim); // no rejected object stays behind
    throw e;
  }
  await record(env, claim, env.DB.prepare(
    `INSERT INTO media_assets (id, r2_key, content_type, size_bytes, original_name, uploaded_by, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE EXISTS (SELECT 1 FROM media_objects WHERE r2_key = ?2 AND claim = ?8 AND state = 'stored')`,
  ).bind(uid(), key, type.mime, size, name.slice(0, 200), adminId, nowIso(), claim.claim));
  return `/media/${key}`;
}

/** Last step of every upload. After an error it first asks whether the change was made, so a recorded file is never deleted. */
async function record(env: Env, claim: Claim, entry: D1PreparedStatement) {
  let error: unknown = new HttpError(409, "The upload took too long. Please try again.");
  try {
    if (await confirm(env, claim, entry)) return;
  } catch (e) {
    error = e;
    if (await isStored(env, claim.key)) return; // if this fails too, the pending row keeps the file counted and sweep() cleans up
  }
  await release(env, claim);
  throw error;
}

const typeOf = (key: string) => TYPES[(/^uploads\/.+\.([a-z0-9]+)$/.exec(key)?.[1] ?? "")]?.mime ?? null;

// ---------- Smaller copies ----------
// The admin's browser resizes each photo before upload (frontend/src/utils/imageSizes.ts) and sends the copies here.
// That needs no paid service and no Worker CPU. "max" is the largest copy (2400 px) and, unlike the original,
// carries no camera metadata such as GPS position.
const MAX_VARIANT = 5 * MB;

export async function handleVariant(env: Env, req: Request, key: string, size: string) {
  requireStorage(env);
  if (!(SIZES as readonly string[]).includes(size)) throw new HttpError(400, "Unknown image size");
  const asset = await env.DB.prepare("SELECT id, content_type FROM media_assets WHERE r2_key = ?").bind(key).first<{ id: string; content_type: string }>();
  if (!asset || !asset.content_type.startsWith("image/")) throw new HttpError(404, "Image not found");
  const length = Number(req.headers.get("content-length"));
  if (!length) throw new HttpError(411, "Content-Length required");
  if (length > MAX_VARIANT) throw new HttpError(413, "Image copy is too large");
  const bytes = new Uint8Array(await req.arrayBuffer()); // small and bounded, so buffering is fine
  const type = signatureMatches(bytes, "webp") ? "image/webp" : signatureMatches(bytes, "jpg") ? "image/jpeg" : null;
  if (!type) throw new HttpError(400, "Image copies must be WebP or JPEG");
  const claim = await reserve(env, variantKey(key, size), key, bytes.byteLength);
  if (claim) {
    try {
      await env.MEDIA.put(claim.key, bytes, { httpMetadata: { contentType: type } });
    } catch (e) {
      await release(env, claim);
      throw e;
    }
    // json_insert('$[#]') appends in one statement, so parallel uploads cannot lose each other's entry.
    await record(env, claim, env.DB.prepare(
      `UPDATE media_assets SET variants = json_insert(variants, '$[#]', ?2) WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM json_each(variants) WHERE value = ?2)
         AND EXISTS (SELECT 1 FROM media_objects WHERE r2_key = ?3 AND claim = ?4 AND state = 'stored')`,
    ).bind(asset.id, size, claim.key, claim.claim));
    if (!(await env.DB.prepare("SELECT 1 FROM media_assets WHERE id = ?").bind(asset.id).first())) { // deleted in the meantime
      await env.MEDIA.delete(claim.key);
      await env.DB.prepare("DELETE FROM media_objects WHERE r2_key = ?").bind(claim.key).run();
      throw new HttpError(404, "Image not found");
    }
  }
  return { key, size, contentType: type };
}

// ---------- Library and bin ----------
const DAY = 86_400_000;
const GRACE_DAYS = 7; // a fresh upload may belong to a form nobody has saved yet
const BIN_DAYS = 30;
interface AssetRow { id: string; r2_key: string; content_type: string; size_bytes: number; original_name: string | null; created_at: string; variants: string; trashed_at: string | null }

/** Every uploaded file that content refers to, with the places that use it. */
async function references(env: Env): Promise<Map<string, string[]>> {
  const [products, categories, pages] = await env.DB.batch<{ url: string; place: string }>([
    env.DB.prepare("SELECT m.url AS url, 'Product: ' || p.name AS place FROM product_media m JOIN products p ON p.id = m.product_id WHERE m.url LIKE '%/media/uploads/%'"),
    env.DB.prepare("SELECT cover_image AS url, 'Category: ' || name AS place FROM categories WHERE cover_image LIKE '%/media/uploads/%'"),
    env.DB.prepare("SELECT content AS url, 'Website pages' AS place FROM homepage_content"),
  ]);
  const used = new Map<string, string[]>();
  for (const row of [...products.results, ...categories.results, ...pages.results]) {
    for (const [, raw] of row.url.matchAll(/\/media\/(uploads\/[^\s"'?#\\]+)/g)) {
      let key = raw;
      try { key = decodeURIComponent(raw); } catch { /* keep the raw text */ }
      const places = used.get(key) ?? [];
      if (!places.includes(row.place)) places.push(row.place);
      used.set(key, places);
    }
  }
  return used;
}

const daysSince = (iso: string) => (Date.now() - Date.parse(iso)) / DAY;

function describe(env: Env, a: AssetRow, usedIn: string[]) {
  const trashed = a.trashed_at !== null;
  return {
    id: a.id, url: `/media/${a.r2_key}`, name: a.original_name || a.r2_key.split("/").pop(), contentType: a.content_type,
    sizeBytes: a.size_bytes, createdAt: a.created_at, sizes: parseJson<string[]>(a.variants, []), usedIn, trashedAt: a.trashed_at,
    canTrash: !trashed && usedIn.length === 0 && daysSince(a.created_at) >= GRACE_DAYS,
    canPurge: trashed && usedIn.length === 0 && daysSince(a.trashed_at!) >= BIN_DAYS && env.MEDIA_PURGE_ENABLED === "true",
  };
}

export async function listMedia(env: Env) {
  const [rows, used] = await Promise.all([
    env.DB.prepare("SELECT * FROM media_assets ORDER BY created_at DESC LIMIT 1000").all<AssetRow>(),
    references(env),
  ]);
  return {
    files: rows.results.map((a) => describe(env, a, used.get(a.r2_key) ?? [])),
    graceDays: GRACE_DAYS, binDays: BIN_DAYS, purgeEnabled: env.MEDIA_PURGE_ENABLED === "true",
  };
}

async function loadAsset(env: Env, id: string) {
  const a = await env.DB.prepare("SELECT * FROM media_assets WHERE id = ?").bind(id).first<AssetRow>();
  if (!a) throw new HttpError(404, "File not found");
  return { row: a, info: describe(env, a, (await references(env)).get(a.r2_key) ?? []) };
}

export async function setTrashed(env: Env, id: string, trash: boolean) {
  const { info } = await loadAsset(env, id);
  if (trash && info.usedIn.length) throw new HttpError(409, `This file is still used in ${info.usedIn.join(", ")}`);
  if (trash && !info.trashedAt && !info.canTrash) throw new HttpError(409, `Files can be moved to the bin ${GRACE_DAYS} days after upload`);
  await env.DB.prepare("UPDATE media_assets SET trashed_at = CASE WHEN ?2 THEN COALESCE(trashed_at, ?3) ELSE NULL END WHERE id = ?1")
    .bind(id, trash ? 1 : 0, nowIso()).run();
  return (await loadAsset(env, id)).info;
}

/** "Check storage" in the media library. With `repair`, also makes the tables agree with the bucket. */
export async function storageReport(env: Env, repair = false) {
  const done = repair ? await reconcile(env, typeOf, async () => new Set((await references(env)).keys())) : null;
  return { ...(await checkStorage(env, typeOf)), done };
}

/** Deletes a file for good. Usage is checked again here, at the last moment. Objects go first: if the database then fails, they stay counted and this can be repeated. */
export async function purgeMedia(env: Env, id: string) {
  requireStorage(env);
  const { row, info } = await loadAsset(env, id);
  if (env.MEDIA_PURGE_ENABLED !== "true") throw new HttpError(403, "Permanent deletion is switched off");
  if (info.usedIn.length) throw new HttpError(409, `This file is still used in ${info.usedIn.join(", ")}`);
  if (!info.canPurge) throw new HttpError(409, `Files can be deleted after ${BIN_DAYS} days in the bin`);
  await env.MEDIA.delete([...SIZES.map((s) => variantKey(row.r2_key, s)), row.r2_key]);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM media_assets WHERE id = ?").bind(id),
    env.DB.prepare("DELETE FROM media_objects WHERE asset_key = ?").bind(row.r2_key),
  ]);
}

/** Picks what to send for /media/<key>. Photos go out as a resized copy when one exists; ?original=1 is for admins. */
async function pickObject(env: Env, req: Request, key: string, q: URLSearchParams): Promise<{ key: string; exact: boolean }> {
  if (/\.(mp4|webm|mov|ogg|gif)$/i.test(key)) return { key, exact: true };
  if (q.get("original") === "1") {
    if (!(await getSession(env, req))) throw new HttpError(403, "Sign in to download the original");
    return { key, exact: false };
  }
  const wanted = SIZES.find((s) => s === `w${q.get("w")}`);
  for (const size of wanted ? [wanted, "max"] : ["max"]) {
    if (await env.MEDIA.head(variantKey(key, size))) return { key: variantKey(key, size), exact: true };
  }
  return { key, exact: false }; // copies may still be uploading, so this answer must not be cached for long
}

/** GET/HEAD /media/<key>: conditional requests, byte ranges (needed for video seeking), immutable caching. */
export async function serveMedia(env: Env, req: Request, requested: string, q = new URLSearchParams()): Promise<Response> {
  if (!requested.startsWith("uploads/") || !env.MEDIA) return new Response("Not found", { status: 404 });
  const { key, exact } = await pickObject(env, req, requested, q);
  const base = (o: R2Object) => {
    const h = new Headers({
      "Content-Type": o.httpMetadata?.contentType || "application/octet-stream",
      ETag: o.httpEtag,
      // Keys are unique per upload, so a final answer never changes.
      "Cache-Control": q.get("original") === "1" ? "private, no-store" : exact ? "public, max-age=31536000, immutable" : "public, max-age=300",
      "Accept-Ranges": "bytes",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    });
    return h;
  };
  if (req.method === "HEAD") {
    const o = await env.MEDIA.head(key);
    if (!o) return new Response(null, { status: 404 });
    const h = base(o);
    h.set("Content-Length", String(o.size));
    return new Response(null, { headers: h });
  }
  const wantsRange = req.headers.has("range");
  let obj: R2ObjectBody | R2Object | null;
  try {
    obj = await env.MEDIA.get(key, { onlyIf: req.headers, ...(wantsRange ? { range: req.headers } : {}) });
  } catch {
    return new Response("Range not satisfiable", { status: 416 });
  }
  if (!obj) return new Response("Not found", { status: 404 });
  const h = base(obj);
  if (!("body" in obj) || !obj.body) return new Response(null, { status: 304, headers: h });
  const r = obj.range as { offset?: number; length?: number; suffix?: number } | undefined;
  if (wantsRange && r) {
    const offset = r.suffix !== undefined ? Math.max(0, obj.size - r.suffix) : r.offset ?? 0;
    const length = r.suffix !== undefined ? Math.min(r.suffix, obj.size) : r.length ?? obj.size - offset;
    h.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${obj.size}`);
    h.set("Content-Length", String(length));
    return new Response(obj.body, { status: 206, headers: h });
  }
  h.set("Content-Length", String(obj.size));
  return new Response(obj.body, { headers: h });
}
