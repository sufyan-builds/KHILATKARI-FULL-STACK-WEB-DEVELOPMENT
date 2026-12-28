// Products and categories (D1). Every value reaches SQL through a bound parameter.
import type { z } from "zod";
import { Env, HttpError, likeEscape, nowIso, parseJson, slugify, uid } from "./lib";
import type { CategoryCreate, CategoryUpdate, ProductCreate, ProductUpdate } from "./schemas";

// ---------- Products ----------
interface ProductRow {
  id: string; slug: string; name: string; category: string; category_id: string;
  description: string | null; price: number | null; price_display_mode: string;
  fabric: string | null; craftsmanship: string | null; color: string | null; occasion: string | null;
  sizes: string; featured: number; available: number; availability: string;
  created_at: string; updated_at: string; media: string | null;
}

// Media is aggregated in a subquery so a list of N products is one query, not N+1.
const PRODUCT_SELECT = `
  SELECT p.*, c.name AS category,
    (SELECT json_group_array(json_object('k', m.kind, 'u', m.url, 'p', m.position))
       FROM product_media m WHERE m.product_id = p.id) AS media
  FROM products p JOIN categories c ON c.id = p.category_id`;

function toProduct(r: ProductRow) {
  const media = parseJson<{ k: string; u: string; p: number }[]>(r.media, []).sort((a, b) => a.p - b.p);
  return {
    id: r.id, name: r.name, slug: r.slug, category: r.category, description: r.description, price: r.price,
    priceDisplayMode: r.price_display_mode, fabric: r.fabric, craftsmanship: r.craftsmanship, color: r.color,
    occasion: r.occasion, sizes: parseJson<string[]>(r.sizes, []),
    images: media.filter((m) => m.k === "image").map((m) => m.u),
    videos: media.filter((m) => m.k === "video").map((m) => m.u),
    featured: !!r.featured, available: !!r.available, availability: r.availability,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
export type Product = ReturnType<typeof toProduct>;

/** For visitors: a price kept for a "price on request" piece is not sent. The site hides it, so the API must too. */
export function forPublic(p: Product): Product {
  return p.priceDisplayMode === "fixed_price" ? p : { ...p, price: null };
}

export async function listProducts(
  env: Env,
  q: { category?: string; search?: string; featured?: boolean; availableOnly: boolean; page: number; limit: number },
) {
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.availableOnly) where.push("p.available = 1");
  if (q.category && q.category !== "All") {
    where.push("(c.slug = ? OR c.name = ?)"); // name is COLLATE NOCASE
    args.push(q.category.trim().toLowerCase(), q.category.trim());
  }
  if (q.search?.trim()) {
    const like = `%${likeEscape(q.search.trim().slice(0, 100))}%`;
    const cols = ["p.name", "p.description", "p.color", "p.fabric", "p.craftsmanship", "c.name"];
    where.push("(" + cols.map((c) => `${c} LIKE ? ESCAPE '\\'`).join(" OR ") + ")");
    args.push(...cols.map(() => like));
  }
  if (q.featured !== undefined) {
    where.push("p.featured = ?");
    args.push(q.featured ? 1 : 0);
  }
  const clause = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  const [count, rows] = await env.DB.batch<any>([
    env.DB.prepare(`SELECT COUNT(*) AS n FROM products p JOIN categories c ON c.id = p.category_id${clause}`).bind(...args),
    env.DB.prepare(`${PRODUCT_SELECT}${clause} ORDER BY p.created_at DESC, p.id LIMIT ? OFFSET ?`).bind(
      ...args, q.limit, (q.page - 1) * q.limit,
    ),
  ]);
  const total = count.results[0].n as number;
  return {
    products: (rows.results as ProductRow[]).map(toProduct),
    total, page: q.page, pages: Math.ceil(total / q.limit),
  };
}

export async function getProduct(env: Env, by: "id" | "slug", value: string, availableOnly = false): Promise<Product | null> {
  const row = await env.DB.prepare(`${PRODUCT_SELECT} WHERE p.${by} = ?${availableOnly ? " AND p.available = 1" : ""}`)
    .bind(value)
    .first<ProductRow>();
  return row ? toProduct(row) : null;
}

async function categoryIdByName(env: Env, name: string): Promise<string> {
  const row = await env.DB.prepare("SELECT id FROM categories WHERE name = ? OR slug = ?")
    .bind(name, name.toLowerCase())
    .first<{ id: string }>();
  if (!row) throw new HttpError(400, `Category '${name}' does not exist`);
  return row.id;
}

async function freeSlug(env: Env, table: "products" | "categories", wanted: string, exceptId = ""): Promise<string> {
  const base = slugify(wanted) || "item";
  for (let i = 0; i < 50; i++) {
    const slug = i === 0 ? base : `${base}-${i}`;
    const hit = await env.DB.prepare(`SELECT 1 FROM ${table} WHERE slug = ? AND id <> ?`).bind(slug, exceptId).first();
    if (!hit) return slug;
  }
  return `${base}-${uid().slice(0, 8)}`;
}

function mediaInserts(env: Env, productId: string, kind: "image" | "video", urls: string[]) {
  return urls.map((url, i) =>
    env.DB.prepare("INSERT INTO product_media (id, product_id, kind, url, position) VALUES (?, ?, ?, ?, ?)").bind(
      uid(), productId, kind, url, i,
    ),
  );
}

export async function createProduct(env: Env, d: z.output<typeof ProductCreate>) {
  const id = uid();
  const now = nowIso();
  const categoryId = await categoryIdByName(env, d.category);
  const slug = await freeSlug(env, "products", d.slug || d.name);
  // batch() is a transaction: the product and its media are written together or not at all.
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO products (id, slug, name, category_id, description, price, price_display_mode, fabric, craftsmanship,
         color, occasion, sizes, featured, available, availability, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).bind(
      id, slug, d.name, categoryId, d.description ?? null, d.price ?? null, d.priceDisplayMode, d.fabric ?? null,
      d.craftsmanship ?? null, d.color ?? null, d.occasion ?? null, JSON.stringify(d.sizes), d.featured ? 1 : 0,
      d.available ? 1 : 0, d.availability, now, now,
    ),
    ...mediaInserts(env, id, "image", d.images),
    ...mediaInserts(env, id, "video", d.videos),
  ]);
  return getProduct(env, "id", id);
}

export async function updateProduct(env: Env, id: string, d: z.output<typeof ProductUpdate>) {
  if (!(await env.DB.prepare("SELECT 1 FROM products WHERE id = ?").bind(id).first())) return null;
  const set: string[] = [];
  const args: unknown[] = [];
  const put = (col: string, v: unknown) => { set.push(`${col} = ?`); args.push(v); };
  if (d.name !== undefined) put("name", d.name);
  if (d.slug) put("slug", await freeSlug(env, "products", d.slug, id));
  if (d.category !== undefined) put("category_id", await categoryIdByName(env, d.category));
  if (d.description !== undefined) put("description", d.description);
  if (d.price !== undefined) put("price", d.price);
  if (d.priceDisplayMode !== undefined) put("price_display_mode", d.priceDisplayMode);
  if (d.fabric !== undefined) put("fabric", d.fabric);
  if (d.craftsmanship !== undefined) put("craftsmanship", d.craftsmanship);
  if (d.color !== undefined) put("color", d.color);
  if (d.occasion !== undefined) put("occasion", d.occasion);
  if (d.sizes !== undefined) put("sizes", JSON.stringify(d.sizes));
  if (d.featured !== undefined) put("featured", d.featured ? 1 : 0);
  if (d.available !== undefined) put("available", d.available ? 1 : 0);
  if (d.availability !== undefined) put("availability", d.availability);
  put("updated_at", nowIso());

  const stmts = [env.DB.prepare(`UPDATE products SET ${set.join(", ")} WHERE id = ?`).bind(...args, id)];
  for (const [kind, urls] of [["image", d.images], ["video", d.videos]] as const) {
    if (urls === undefined) continue;
    stmts.push(env.DB.prepare("DELETE FROM product_media WHERE product_id = ? AND kind = ?").bind(id, kind));
    stmts.push(...mediaInserts(env, id, kind, urls));
  }
  await env.DB.batch(stmts);
  return getProduct(env, "id", id);
}

export async function deleteProduct(env: Env, id: string): Promise<boolean> {
  // product_media rows go with it (ON DELETE CASCADE); appointments keep their row (SET NULL).
  // Stored media files are deliberately NOT deleted here.
  const r = await env.DB.prepare("DELETE FROM products WHERE id = ? RETURNING id").bind(id).first();
  return !!r;
}

export async function collectionsSummary(env: Env) {
  const r = await env.DB.prepare(
    `SELECT c.name AS category, COUNT(*) AS count FROM products p JOIN categories c ON c.id = p.category_id
      WHERE p.available = 1 GROUP BY c.id ORDER BY count DESC, c.name`,
  ).all();
  return r.results;
}

// ---------- Categories ----------
const CATEGORY_SELECT = `
  SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS product_count FROM categories c`;

function toCategory(r: any) {
  return {
    id: r.id as string, name: r.name as string, slug: r.slug as string, description: r.description,
    coverImage: r.cover_image, imagePosition: { zoom: r.image_zoom, posX: r.image_pos_x, posY: r.image_pos_y },
    featuredOnHomepage: !!r.featured_on_homepage, homepageDescription: r.homepage_description,
    homepageOrder: r.homepage_order, displayOrder: r.display_order, isActive: !!r.is_active,
    productCount: r.product_count as number, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

export async function listCategories(env: Env, mode: "all" | "active" | "homepage") {
  const where = { all: "", active: " WHERE c.is_active = 1", homepage: " WHERE c.is_active = 1 AND c.featured_on_homepage = 1" }[mode];
  const order = mode === "homepage" ? "c.homepage_order" : "c.display_order";
  const r = await env.DB.prepare(`${CATEGORY_SELECT}${where} ORDER BY ${order}, c.name`).all();
  return r.results.map(toCategory);
}

export async function getCategory(env: Env, key: string, activeOnly = false) {
  const r = await env.DB.prepare(
    `${CATEGORY_SELECT} WHERE (c.id = ?1 OR c.slug = ?2 OR c.name = ?1)${activeOnly ? " AND c.is_active = 1" : ""}`,
  ).bind(key.trim(), key.trim().toLowerCase()).first();
  return r ? toCategory(r) : null;
}

async function assertNameFree(env: Env, name: string, exceptId = "") {
  const dup = await env.DB.prepare("SELECT 1 FROM categories WHERE name = ? AND id <> ?").bind(name, exceptId).first();
  if (dup) throw new HttpError(400, `Category with name '${name}' already exists.`);
}

export async function createCategory(env: Env, d: z.output<typeof CategoryCreate>) {
  await assertNameFree(env, d.name);
  const id = uid();
  const now = nowIso();
  const pos = d.imagePosition ?? { zoom: 1, posX: 50, posY: 0 };
  await env.DB.prepare(
    `INSERT INTO categories (id, name, slug, description, cover_image, image_zoom, image_pos_x, image_pos_y,
       featured_on_homepage, homepage_description, homepage_order, display_order, is_active, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).bind(
    id, d.name, await freeSlug(env, "categories", d.slug || d.name), d.description ?? null, d.coverImage ?? null,
    pos.zoom, pos.posX, pos.posY, d.featuredOnHomepage ? 1 : 0, d.homepageDescription ?? null, d.homepageOrder,
    d.displayOrder, d.isActive ? 1 : 0, now, now,
  ).run();
  return getCategory(env, id);
}

export async function updateCategory(env: Env, id: string, d: z.output<typeof CategoryUpdate>) {
  const old = await env.DB.prepare("SELECT name FROM categories WHERE id = ?").bind(id).first<{ name: string }>();
  if (!old) return null;
  const now = nowIso();
  const set: string[] = [];
  const args: unknown[] = [];
  const put = (col: string, v: unknown) => { set.push(`${col} = ?`); args.push(v); };
  if (d.name !== undefined && d.name !== old.name) {
    await assertNameFree(env, d.name, id);
    put("name", d.name);
  }
  if (d.slug) {
    const slug = slugify(d.slug);
    const dup = await env.DB.prepare("SELECT 1 FROM categories WHERE slug = ? AND id <> ?").bind(slug, id).first();
    if (!slug || dup) throw new HttpError(400, `Another category with slug '${slug}' already exists.`);
    put("slug", slug);
  }
  if (d.description !== undefined) put("description", d.description);
  if (d.coverImage !== undefined) put("cover_image", d.coverImage);
  if (d.imagePosition) {
    put("image_zoom", d.imagePosition.zoom);
    put("image_pos_x", d.imagePosition.posX);
    put("image_pos_y", d.imagePosition.posY);
  }
  if (d.featuredOnHomepage !== undefined) put("featured_on_homepage", d.featuredOnHomepage ? 1 : 0);
  if (d.homepageDescription !== undefined) put("homepage_description", d.homepageDescription);
  if (d.homepageOrder !== undefined) put("homepage_order", d.homepageOrder);
  if (d.displayOrder !== undefined) put("display_order", d.displayOrder);
  if (d.isActive !== undefined) put("is_active", d.isActive ? 1 : 0);
  put("updated_at", now);

  const stmts = [env.DB.prepare(`UPDATE categories SET ${set.join(", ")} WHERE id = ?`).bind(...args, id)];
  if (d.name !== undefined && d.name !== old.name) {
    // Products follow automatically (foreign key). Appointments store the name as text, so sync it here.
    stmts.push(env.DB.prepare("UPDATE appointments SET collection = ?, updated_at = ? WHERE collection = ?").bind(d.name, now, old.name));
  }
  await env.DB.batch(stmts);
  return getCategory(env, id);
}

export async function deleteCategory(env: Env, id: string): Promise<boolean> {
  const row = await env.DB.prepare(`${CATEGORY_SELECT} WHERE c.id = ?`).bind(id).first<any>();
  if (!row) return false;
  if (row.product_count > 0) {
    throw new HttpError(
      400,
      `Cannot delete category '${row.name}' because ${row.product_count} product(s) are currently assigned to it. ` +
        "Please reassign those products to another category first, or set this category to Hidden/Archived.",
    );
  }
  await env.DB.prepare("DELETE FROM categories WHERE id = ?").bind(id).run(); // FK RESTRICT is the backstop for races
  return true;
}

export async function reassignProducts(env: Env, source: string, target: string): Promise<number> {
  const from = await categoryIdByName(env, source);
  const to = await categoryIdByName(env, target);
  if (from === to) return 0;
  const r = await env.DB.prepare("UPDATE products SET category_id = ?, updated_at = ? WHERE category_id = ? RETURNING id")
    .bind(to, nowIso(), from)
    .all();
  return r.results.length;
}
