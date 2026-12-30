// Appointments, dashboard stats and homepage CMS content.
import type { z } from "zod";
import defaults from "./homepage-defaults.json";
import { Env, HttpError, nowIso, parseJson, uid } from "./lib";
import type { AppointmentCreate, HomepageUpdate, StatusUpdate } from "./schemas";
import { expiredRows } from "./security";

// ---------- Appointments ----------
function toAppointment(r: any) {
  return {
    id: r.id as string, customerName: r.customer_name, phone: r.phone, email: r.email, city: r.city,
    preferredDate: r.preferred_date, preferredTime: r.preferred_time, collection: r.collection,
    interestedPiece: r.interested_piece, productId: r.product_id, message: r.message, status: r.status,
    adminNotes: r.admin_notes, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

export async function createAppointment(env: Env, d: z.output<typeof AppointmentCreate>) {
  // An unknown product id must not lose the booking: keep the request, drop the link.
  const product = d.productId
    ? await env.DB.prepare("SELECT id FROM products WHERE id = ?").bind(d.productId).first<{ id: string }>()
    : null;
  const id = uid();
  const now = nowIso();
  await env.DB.batch([env.DB.prepare(
    `INSERT INTO appointments (id, customer_name, phone, email, city, preferred_date, preferred_time, collection,
       interested_piece, product_id, message, status, admin_notes, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,'pending','',?,?)`,
  ).bind(
    id, d.customerName, d.phone, d.email ?? null, d.city, d.preferredDate, d.preferredTime, d.collection,
    d.interestedPiece ?? null, product?.id ?? null, d.message ?? null, now, now,
  ), ...expiredRows(env)]);
  return getAppointment(env, id);
}

export async function getAppointment(env: Env, id: string) {
  const r = await env.DB.prepare("SELECT * FROM appointments WHERE id = ?").bind(id).first();
  return r ? toAppointment(r) : null;
}

export async function listAppointments(
  env: Env,
  q: { status?: string; city?: string; date?: string; page: number; limit: number },
) {
  const where: string[] = [];
  const args: unknown[] = [];
  for (const [col, v] of [["status", q.status], ["city", q.city], ["preferred_date", q.date]] as const) {
    if (v) { where.push(`${col} = ?`); args.push(v); }
  }
  const clause = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  const [count, rows] = await env.DB.batch<any>([
    env.DB.prepare(`SELECT COUNT(*) AS n FROM appointments${clause}`).bind(...args),
    env.DB.prepare(`SELECT * FROM appointments${clause} ORDER BY created_at DESC, id LIMIT ? OFFSET ?`).bind(
      ...args, q.limit, (q.page - 1) * q.limit,
    ),
  ]);
  const total = count.results[0].n as number;
  return { appointments: rows.results.map(toAppointment), total, page: q.page, pages: Math.ceil(total / q.limit) };
}

export async function updateAppointment(env: Env, id: string, d: z.output<typeof StatusUpdate>) {
  await env.DB.prepare(
    "UPDATE appointments SET status = ?, admin_notes = COALESCE(?, admin_notes), updated_at = ? WHERE id = ?",
  ).bind(d.status, d.adminNotes ?? null, nowIso(), id).run();
  return getAppointment(env, id);
}

// ---------- Dashboard ----------
export async function stats(env: Env) {
  // The business runs on Pakistan time (UTC+5, no DST), so "today" must too.
  const today = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
  const [p, a, c] = await env.DB.batch<any>([
    env.DB.prepare("SELECT COUNT(*) AS totalProducts, COALESCE(SUM(featured), 0) AS featuredProducts FROM products"),
    env.DB.prepare(
      `SELECT COUNT(*) AS totalAppointments,
         COALESCE(SUM(status = 'pending'), 0) AS pendingAppointments,
         COALESCE(SUM(status = 'contacted'), 0) AS contactedAppointments,
         COALESCE(SUM(status = 'confirmed'), 0) AS confirmedAppointments,
         COALESCE(SUM(status = 'completed'), 0) AS completedAppointments,
         COALESCE(SUM(status = 'cancelled'), 0) AS cancelledAppointments,
         COALESCE(SUM(preferred_date = ?1), 0) AS todayAppointments,
         COALESCE(SUM(status IN ('confirmed','contacted') AND preferred_date >= ?1), 0) AS upcomingAppointments
       FROM appointments`,
    ).bind(today),
    env.DB.prepare("SELECT city, COUNT(*) AS n FROM appointments GROUP BY city ORDER BY n DESC"),
  ]);
  return {
    ...p.results[0],
    ...a.results[0],
    cityBreakdown: Object.fromEntries(c.results.map((r: any) => [r.city, r.n])),
  };
}

// ---------- Homepage CMS ----------
type Json = Record<string, any>;

function deepMerge(target: Json, source: Json): Json {
  for (const [k, v] of Object.entries(source)) {
    if (v && typeof v === "object" && !Array.isArray(v) && target[k] && typeof target[k] === "object" && !Array.isArray(target[k])) {
      deepMerge(target[k], v);
    } else if (v !== undefined) {
      target[k] = structuredClone(v); // explicit null / "" / [] is honoured so sections can be cleared
    }
  }
  return target;
}

async function readHomepage(env: Env): Promise<{ content: Json; storedAt: string | null }> {
  const row = await env.DB.prepare("SELECT content, updated_at FROM homepage_content WHERE key = 'homepage_main'")
    .first<{ content: string; updated_at: string }>();
  const content = structuredClone(defaults) as Json;
  if (!row) return { content, storedAt: null };
  deepMerge(content, parseJson<Json>(row.content, {}));
  content.updatedAt = row.updated_at;
  return { content, storedAt: row.updated_at };
}

export async function getHomepage(env: Env): Promise<Json> {
  return (await readHomepage(env)).content;
}

const CONFLICT = "Conflict: Homepage content has been updated by another action. Please refresh to load the latest version.";

export async function updateHomepage(env: Env, patch: z.output<typeof HomepageUpdate>): Promise<Json> {
  const { expectedUpdatedAt, ...changes } = patch;
  const { content, storedAt } = await readHomepage(env);
  if (expectedUpdatedAt && storedAt && expectedUpdatedAt !== storedAt) throw new HttpError(409, CONFLICT);
  deepMerge(content, changes);
  const now = nowIso();
  content.updatedAt = now;
  if (storedAt === null) {
    await env.DB.prepare("INSERT INTO homepage_content (key, content, updated_at) VALUES ('homepage_main', ?, ?)")
      .bind(JSON.stringify(content), now).run();
  } else {
    // Compare-and-swap: two simultaneous saves cannot silently overwrite each other.
    const r = await env.DB.prepare(
      "UPDATE homepage_content SET content = ?, updated_at = ? WHERE key = 'homepage_main' AND updated_at = ? RETURNING key",
    ).bind(JSON.stringify(content), now, storedAt).first();
    if (!r) throw new HttpError(409, CONFLICT);
  }
  return content;
}

export async function resetHomepage(env: Env): Promise<Json> {
  const now = nowIso();
  const content = { ...structuredClone(defaults), updatedAt: now };
  await env.DB.prepare(
    `INSERT INTO homepage_content (key, content, updated_at) VALUES ('homepage_main', ?1, ?2)
     ON CONFLICT(key) DO UPDATE SET content = ?1, updated_at = ?2`,
  ).bind(JSON.stringify(content), now).run();
  return content;
}
