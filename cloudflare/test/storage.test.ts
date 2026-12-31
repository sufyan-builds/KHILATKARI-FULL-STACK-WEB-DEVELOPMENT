import { beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/lib";
import { ORIGIN, type Session, body, env, login, reset } from "./helpers";

let s: Session;
beforeEach(async () => { await reset(); s = await login(); vi.restoreAllMocks(); });

const JPEG = (size: number) => { const b = new Uint8Array(size).fill(7); b.set([0xff, 0xd8, 0xff, 0xe0]); return b; };
const gb = (bytes: number) => String(bytes / 1e9);
const send = (e: Partial<Env>, method: string, path: string, bytes?: Uint8Array) =>
  (worker.fetch as any)(new Request(ORIGIN + path, {
    method, body: bytes, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(bytes ? { "content-length": String(bytes.byteLength) } : {}) },
  }), { ...env, ...e }) as Promise<Response>;
const upload = (size: number, e: Partial<Env> = {}, name = "a.jpg") => send(e, "POST", `/api/admin/upload?name=${name}`, JPEG(size));
const copy = (key: string, size: string, bytes: number, e: Partial<Env> = {}) => send(e, "POST", `/api/admin/upload/variant?of=${encodeURIComponent(key)}&size=${size}`, JPEG(bytes));
const keyOf = async (r: Response) => (await body(r)).data.urls[0].slice("/media/".length) as string;
const check = async () => (await body(await send({}, "GET", "/api/admin/media/check"))).data;
const repair = async (e: Partial<Env> = {}) => (await body(await send(e, "POST", "/api/admin/media/repair"))).data;
const inBucket = async () => (await env.MEDIA.list()).objects.reduce((n, o) => n + o.size, 0);
const counted = async () => (await env.DB.prepare("SELECT COALESCE(SUM(size_bytes),0) AS n FROM media_objects").first("n")) as number;
const rows = async (state: string) => (await env.DB.prepare("SELECT COUNT(*) AS n FROM media_objects WHERE state = ?").bind(state).first("n")) as number;
/** The bucket with some calls replaced, to stage failures. */
const bucket = (over: Record<string, unknown>) => ({ MEDIA: new Proxy(env.MEDIA, { get: (t: any, k: string) => over[k] ?? (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }) as R2Bucket });
/** The database where the n-th batch() call fails, before or after it was carried out. */
const failingBatch = (when: "before" | "after", isUpload = (sql: number) => sql === 2) => ({ DB: new Proxy(env.DB, { get: (t: any, k: string) => k === "batch"
  ? async (list: unknown[]) => { if (!isUpload(list.length)) return t.batch(list); if (when === "after") await t.batch(list); throw new Error("connection lost"); }
  : typeof t[k] === "function" ? t[k].bind(t) : t[k] }) as D1Database });

describe("storage limit", () => {
  it("counts originals and copies: the table always equals the bucket", async () => {
    const key = await keyOf(await upload(1000));
    for (const [size, n] of [["w480", 100], ["w960", 200], ["max", 300]] as const) expect((await copy(key, size, n)).status).toBe(201);
    expect([await counted(), await inBucket()]).toEqual([1600, 1600]);
    expect((await copy(key, "max", 300)).status).toBe(201); // sent again: nothing new is stored
    expect([await counted(), await inBucket()]).toEqual([1600, 1600]);
    expect(await check()).toMatchObject({ objects: 4, bytes: 1600, countedBytes: 1600, unfinished: 0, repairable: 0, leftover: 0 });
  });

  it("lets copies count towards the limit, for the next copy and the next original", async () => {
    const limit = { MEDIA_MAX_GB: gb(1500) };
    const key = await keyOf(await upload(1000, limit));
    expect((await copy(key, "w480", 400, limit)).status).toBe(201);
    expect((await copy(key, "max", 101, limit)).status).toBe(409);
    expect((await upload(101, limit)).status).toBe(409);
    expect((await upload(100, limit)).status).toBe(201); // exactly full is allowed
    expect([await counted(), await inBucket()]).toEqual([1500, 1500]);
  });

  it("lets only as many simultaneous uploads through as fit", async () => {
    const limit = { MEDIA_MAX_GB: gb(3500) };
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => upload(1000, limit, `p${i}.jpg`)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 201, 201, ...Array(9).fill(409)]);
    expect([await counted(), await inBucket(), await rows("pending")]).toEqual([3000, 3000, 0]);
  });

  it("does the same for simultaneous copies", async () => {
    const key = await keyOf(await upload(1000));
    const limit = { MEDIA_MAX_GB: gb(1250) };
    const results = await Promise.all(["w480", "w960", "w1600", "max"].map((size) => copy(key, size, 100, limit)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 201, 409, 409]);
    expect([await counted(), await inBucket()]).toEqual([1200, 1200]);
  });

  it("counts an upload that is still running", async () => {
    let finish!: () => void;
    const gate = new Promise<void>((r) => { finish = r; });
    const slow = upload(1000, { MEDIA_MAX_GB: gb(1500), ...bucket({ put: async (...a: any[]) => { await gate; return (env.MEDIA.put as any)(...a); } }) });
    await vi.waitFor(async () => expect(await rows("pending")).toBe(1));
    expect((await upload(1000, { MEDIA_MAX_GB: gb(1500) })).status).toBe(409);
    finish();
    expect((await slow).status).toBe(201);
  });

  it("gives the space back when a file is deleted for good", async () => {
    const key = await keyOf(await upload(1000));
    await copy(key, "max", 300);
    await env.DB.prepare("UPDATE media_assets SET trashed_at = '2026-01-01T00:00:00.000Z'").run();
    const id = await env.DB.prepare("SELECT id FROM media_assets").first("id");
    const purge = (e: Partial<Env> = {}) => send({ MEDIA_PURGE_ENABLED: "true", ...e }, "DELETE", `/api/admin/media/${id}`);
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await purge(bucket({ delete: async () => { throw new Error("R2 is down"); } }))).status).toBe(500);
    expect(await counted()).toBe(1300); // nothing was deleted, so nothing is given back
    expect((await purge(failingBatch("before"))).status).toBe(500);
    expect(await counted()).toBe(1300); // files gone, rows not: still counted, and it can be repeated
    expect((await purge()).status).toBe(200);
    expect([await counted(), await inBucket()]).toEqual([0, 0]);
  });
});

describe("failed uploads", () => {
  beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });

  it("leaves nothing behind when storing or recording fails", async () => {
    expect((await upload(1000, bucket({ put: async () => { throw new Error("R2 is down"); } }))).status).toBe(500);
    expect((await upload(1000, failingBatch("before"))).status).toBe(500);
    expect((await send({}, "POST", "/api/admin/upload?name=fake.png", JPEG(1000))).status).toBe(400);
    expect([await counted(), await inBucket(), await rows("pending")]).toEqual([0, 0, 0]);

    const key = await keyOf(await upload(1000));
    expect((await copy(key, "max", 100, bucket({ put: async () => { throw new Error("R2 is down"); } }))).status).toBe(500);
    expect((await copy(key, "max", 100, failingBatch("before"))).status).toBe(500);
    expect([await counted(), await inBucket()]).toEqual([1000, 1000]);
    expect((await copy(key, "max", 100)).status).toBe(201); // and it can be sent again
  });

  it("keeps the file when only the database's answer got lost", async () => {
    const r = await upload(1000, failingBatch("after"));
    expect(r.status).toBe(201);
    expect((await env.MEDIA.head(await keyOf(r)))?.size).toBe(1000);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM media_assets").first("n")).toBe(1);
  });

  it("keeps counting an object it could not delete, and removes it later", async () => {
    const broken = bucket({ delete: async () => { throw new Error("R2 is down"); }, get: async () => { throw new Error("R2 is down"); } });
    expect((await upload(1000, broken)).status).toBe(500);
    expect([await counted(), await inBucket(), await rows("pending")]).toEqual([1000, 1000, 1]);
    expect(await check()).toMatchObject({ unfinished: 1, unrecorded: [] });
    expect((await upload(500, { MEDIA_MAX_GB: gb(1400) })).status).toBe(409);
    await env.DB.prepare("UPDATE media_objects SET created_at = '2026-01-01T00:00:00.000Z'").run(); // hours later
    expect((await upload(500, { MEDIA_MAX_GB: gb(1400) })).status).toBe(201);
    expect([await counted(), await inBucket(), await rows("pending")]).toEqual([500, 500, 0]);
  });

  it("lets a copy be sent again after the first attempt was cut off", async () => {
    const key = await keyOf(await upload(1000));
    await env.DB.prepare("INSERT INTO media_objects VALUES (?1, ?2, 100, 'pending', 'dead', ?3)").bind(`variants/${key}/max`, key, new Date().toISOString()).run();
    expect((await copy(key, "max", 100)).status).toBe(409); // may still be running
    await env.DB.prepare("UPDATE media_objects SET created_at = '2026-01-01T00:00:00.000Z' WHERE claim = 'dead'").run();
    expect((await copy(key, "max", 100)).status).toBe(201);
    expect([await counted(), await inBucket()]).toEqual([1100, 1100]);
  });
});

describe("reconciliation", () => {
  it("needs a signed-in admin and the CSRF token", async () => {
    const post = (headers: Record<string, string>) => (worker.fetch as any)(new Request(ORIGIN + "/api/admin/media/repair", { method: "POST", headers }), env);
    expect((await post({})).status).toBe(401);
    expect((await post({ cookie: s.cookie })).status).toBe(403);
  });

  it("counts lost files, returns originals to the library, corrects sizes and clears dead rows", async () => {
    const kept = await keyOf(await upload(1000));
    await copy(kept, "w480", 100);
    await copy(kept, "max", 200);
    const gone = await keyOf(await upload(700, {}, "gone.jpg"));
    await env.MEDIA.delete([gone, `variants/${kept}/w480`]);
    await env.MEDIA.put("uploads/2026-01/lost.jpg", JPEG(400));
    await env.MEDIA.put("variants/uploads/2026-01/lost.jpg/max", JPEG(50));
    await env.MEDIA.put("notes.txt", "hello");
    await env.DB.prepare("UPDATE media_objects SET size_bytes = 5242880 WHERE r2_key = ?").bind(`variants/${kept}/max`).run(); // as after migration 0004

    const before = await check();
    expect(before).toMatchObject({ repairable: 6, missing: [{ key: gone, name: "gone.jpg" }] });
    expect(before.bytes).not.toBe(before.countedBytes);
    const after = await repair();
    expect(after.done).toEqual({ counted: 3, corrected: 1, returned: 1, cleared: 2, removed: 0 });
    expect(after).toMatchObject({ repairable: 0, unrecorded: [], missing: [{ key: gone, name: "gone.jpg" }] }); // a lost file is reported, never forgotten
    expect(after.countedBytes).toBe(after.bytes);
    expect(await inBucket()).toBe(1000 + 200 + 400 + 50 + 5); // nothing was deleted
    const lib = (await env.DB.prepare("SELECT r2_key, content_type, size_bytes, variants FROM media_assets WHERE r2_key <> ? ORDER BY r2_key").bind(gone).all()).results;
    expect(lib).toEqual([
      { r2_key: "uploads/2026-01/lost.jpg", content_type: "image/jpeg", size_bytes: 400, variants: '["max"]' },
      { r2_key: kept, content_type: "image/jpeg", size_bytes: 1000, variants: '["max"]' },
    ]);
    expect((await repair()).done).toEqual({ counted: 0, corrected: 0, returned: 0, cleared: 0, removed: 0 }); // running it again changes nothing
  });

  it("does not disturb an upload that is running", async () => {
    await env.MEDIA.put("uploads/2026-01/new.jpg", JPEG(100));
    await env.DB.prepare("INSERT INTO media_objects VALUES ('uploads/2026-01/new.jpg','uploads/2026-01/new.jpg',100,'pending','x',?)").bind(new Date().toISOString()).run();
    expect((await repair()).done).toEqual({ counted: 0, corrected: 0, returned: 0, cleared: 0, removed: 0 });
    expect([await rows("pending"), await env.DB.prepare("SELECT COUNT(*) AS n FROM media_assets").first("n")]).toEqual([1, 0]);
  });

  it("deletes copies without an original only when permanent deletion is on and no page uses them", async () => {
    await env.MEDIA.put("variants/uploads/2026-01/shown.jpg/max", JPEG(10));
    await env.MEDIA.put("variants/uploads/2026-01/unused.jpg/max", JPEG(20));
    await env.DB.prepare("UPDATE categories SET cover_image = '/media/uploads/2026-01/shown.jpg' WHERE id = 'c1'").run();
    expect(await repair()).toMatchObject({ leftover: 2, countedBytes: 30, done: { removed: 0 } });
    expect(await repair({ MEDIA_PURGE_ENABLED: "true" })).toMatchObject({ leftover: 1, countedBytes: 10, bytes: 10, done: { removed: 1 } });
    expect(await env.MEDIA.head("variants/uploads/2026-01/shown.jpg/max")).not.toBeNull();
  });

  it("runs by itself once a day before an upload, so lost files count towards the limit", async () => {
    await env.MEDIA.put("uploads/2026-01/lost.jpg", JPEG(1000));
    expect((await upload(600, { MEDIA_MAX_GB: gb(1500) })).status).toBe(409);
    expect(await counted()).toBe(1000);
    const list = vi.fn(env.MEDIA.list.bind(env.MEDIA));
    expect((await upload(100, bucket({ list }))).status).toBe(201);
    expect(list).not.toHaveBeenCalled(); // not again today
  });

  it("still accepts uploads when the daily comparison fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await upload(100, bucket({ list: async () => { throw new Error("R2 is slow"); } }))).status).toBe(201);
  });

  it("handles more files than one page of the bucket holds", { timeout: 90_000 }, async () => {
    await Promise.all(Array.from({ length: 1100 }, (_, i) => env.MEDIA.put(`uploads/2026-01/f${i}.jpg`, "x")));
    expect(await repair()).toMatchObject({ objects: 1100, countedBytes: 1100, repairable: 0, done: { counted: 1100, returned: 1100 } });
    for (let i = 0; i < 2; i++) await env.MEDIA.delete((await env.MEDIA.list()).objects.map((o) => o.key));
  });
});
