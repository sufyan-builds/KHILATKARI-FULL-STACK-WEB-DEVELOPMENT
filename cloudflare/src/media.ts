// Media: admin upload into R2, public delivery from R2. No storage credential ever reaches the browser;
// the bucket is private and only reachable through this Worker's binding.
import { Env, HttpError, nowIso, uid } from "./lib";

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
  const key = safeKey(name, ext);
  try {
    const stored = await env.MEDIA.put(key, req.body, { httpMetadata: { contentType: type.mime } });
    if (stored.size !== size) throw new HttpError(400, "Upload was incomplete. Please try again.");
    const head = await env.MEDIA.get(key, { range: { offset: 0, length: Math.min(64, size) } });
    if (!head || !signatureMatches(new Uint8Array(await head.arrayBuffer()), ext)) {
      throw new HttpError(400, `File signature does not match the claimed .${ext.toUpperCase()} format for '${name}'.`);
    }
    await env.DB.prepare(
      "INSERT INTO media_assets (id, r2_key, content_type, size_bytes, original_name, uploaded_by, created_at) VALUES (?,?,?,?,?,?,?)",
    ).bind(uid(), key, type.mime, size, name.slice(0, 200), adminId, nowIso()).run();
  } catch (e) {
    await env.MEDIA.delete(key); // no rejected or unrecorded object stays behind
    throw e;
  }
  return `/media/${key}`;
}

/** GET/HEAD /media/<key>: conditional requests, byte ranges (needed for video seeking), immutable caching. */
export async function serveMedia(env: Env, req: Request, key: string): Promise<Response> {
  if (!key.startsWith("uploads/")) return new Response("Not found", { status: 404 });
  const base = (o: R2Object) => {
    const h = new Headers({
      "Content-Type": o.httpMetadata?.contentType || "application/octet-stream",
      ETag: o.httpEtag,
      "Cache-Control": "public, max-age=31536000, immutable", // keys are unique per upload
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
