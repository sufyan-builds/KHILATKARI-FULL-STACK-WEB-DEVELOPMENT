// Pure conversion of MongoDB documents (mongoexport output) to D1 SQL. No network, no file access.
// Used by import-atlas.mjs and tested by test/atlas-import.test.ts.

const CITIES = ["Lahore", "Islamabad", "Rawalpindi", "Peshawar"];
const STATUSES = ["pending", "contacted", "confirmed", "completed", "cancelled", "rescheduled"];
const AVAILABILITY = ["Available", "Reserved", "Sold", "Archived"];
const MAX_STATEMENT = 95_000; // D1 refuses a statement over 100 KB
const KNOWN_404 = /bc5dcaf289\.mp4$/;

/** mongoexport writes one document per line, or one array with --jsonArray. */
export function parseExport(text) {
  const t = text.replace(/^\uFEFF/, "").trim();
  if (!t) return [];
  return (t[0] === "[" ? JSON.parse(t) : t.split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l))).map(plain);
}

/** Removes the Extended JSON wrappers ($oid, $date, $numberInt ...). */
function plain(v) {
  if (Array.isArray(v)) return v.map(plain);
  if (v === null || typeof v !== "object") return v;
  if ("$oid" in v) return v.$oid;
  if ("$date" in v) {
    const d = plain(v.$date);
    return new Date(typeof d === "string" && !/(z|[+-]\d\d:?\d\d)$/i.test(d) ? d + "Z" : d).toISOString();
  }
  for (const k of ["$numberInt", "$numberLong", "$numberDouble", "$numberDecimal"]) if (k in v) return Number(v[k]);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
}

const slugify = (s) => String(s).toLowerCase().trim().replace(/[^\w\s-]/g, "").replace(/[\s_-]+/g, "-").replace(/^-+|-+$/g, "");
const quote = (v) =>
  v === null || v === undefined ? "NULL"
  : typeof v === "boolean" ? (v ? "1" : "0")
  : typeof v === "number" ? String(v)
  : `'${String(v).replace(/'/g, "''")}'`;

/**
 * Returns { sql, counts, warnings, blockers }. A blocker is a row that cannot be stored without losing
 * or inventing something. The caller must not import while there is one.
 */
export function convert({ categories, products, appointments, homepage }) {
  const sql = [];
  const warnings = [];
  const blockers = [];
  const counts = { categories: 0, products: 0, product_media: 0, appointments: 0, homepage_content: 0 };
  const insert = (table, row, label) => {
    const s = `INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.values(row).map(quote).join(", ")});`;
    if (new TextEncoder().encode(s).length > MAX_STATEMENT) blockers.push(`${label}: too large for one D1 statement`);
    sql.push(s);
    if (table in counts) counts[table]++;
  };
  const when = (v, label) => {
    const d = new Date(typeof v === "string" && !/(z|[+-]\d\d:?\d\d)$/i.test(v) ? v + "Z" : v ?? NaN);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
    blockers.push(`${label}: missing or unreadable date`);
    return "";
  };
  const unique = (label) => {
    const seen = new Set();
    return (value, who) => {
      const k = String(value).toLowerCase();
      if (seen.has(k)) blockers.push(`${who}: duplicate ${label} "${value}"`);
      seen.add(k);
    };
  };
  const checkUrl = (url, label) => {
    if (typeof url === "string" && url.startsWith("/uploads/")) warnings.push(`${label}: ${url} is a file on the old server, copy it before that server is switched off`);
  };

  const categoryIds = new Map();
  const catName = unique("category name"), catSlug = unique("category slug");
  for (const c of categories) {
    const label = `category ${c.name ?? c._id}`;
    if (!c.name) { blockers.push(`${label}: no name`); continue; }
    const slug = c.slug || slugify(c.name);
    catName(c.name, label); catSlug(slug, label);
    checkUrl(c.coverImage, label);
    const pos = c.imagePosition ?? {};
    categoryIds.set(c.name.trim().toLowerCase(), c._id);
    insert("categories", {
      id: c._id, legacy_id: c._id, name: c.name, slug, description: c.description, cover_image: c.coverImage,
      image_zoom: pos.zoom ?? 1, image_pos_x: pos.posX ?? 50, image_pos_y: pos.posY ?? 0,
      featured_on_homepage: Boolean(c.featuredOnHomepage), homepage_description: c.homepageDescription,
      homepage_order: c.homepageOrder ?? 0, display_order: c.displayOrder ?? 0, is_active: c.isActive ?? true,
      created_at: when(c.createdAt, label), updated_at: when(c.updatedAt ?? c.createdAt, label),
    }, label);
  }

  const productIds = new Set();
  const prodSlug = unique("product slug");
  for (const p of products) {
    const label = `product ${p.slug ?? p._id}`;
    if (!p.name || !p.slug) { blockers.push(`${label}: no name or slug`); continue; }
    prodSlug(p.slug, label);
    const catKey = String(p.category || "Chikankari").trim().toLowerCase();
    if (!categoryIds.has(catKey)) {
      // The old database did not enforce this link. Keep the product and its category name, but do not show the category.
      const id = `legacy-${slugify(catKey)}`;
      warnings.push(`${label}: category "${p.category}" no longer exists, it is recreated as a hidden category`);
      categoryIds.set(catKey, id);
      insert("categories", { id, name: String(p.category).trim(), slug: slugify(catKey), is_active: false,
        created_at: when(p.createdAt, label), updated_at: when(p.createdAt, label) }, label);
    }
    const availability = AVAILABILITY.find((a) => a.toLowerCase() === String(p.availability || "Available").trim().toLowerCase());
    if (!availability) blockers.push(`${label}: unknown availability "${p.availability}"`);
    if (p.price != null && !(Number.isFinite(p.price) && p.price >= 0)) blockers.push(`${label}: price is not a number`);
    const mode = p.priceDisplayMode || "price_on_request";
    if (!["fixed_price", "price_on_request"].includes(mode)) blockers.push(`${label}: unknown price mode "${mode}"`);
    productIds.add(p._id);
    insert("products", {
      id: p._id, legacy_id: p._id, slug: p.slug, name: p.name, category_id: categoryIds.get(catKey),
      description: p.description, price: p.price, price_display_mode: mode, fabric: p.fabric, craftsmanship: p.craftsmanship,
      color: p.color, occasion: p.occasion, sizes: JSON.stringify(p.sizes ?? ["Free Size"]), featured: Boolean(p.featured),
      available: p.available ?? true, availability, created_at: when(p.createdAt, label), updated_at: when(p.updatedAt ?? p.createdAt, label),
    }, label);
    for (const [kind, list] of [["image", p.images ?? []], ["video", p.videos ?? []]]) {
      list.forEach((url, i) => {
        checkUrl(url, label);
        insert("product_media", { id: `${p._id}-${kind}-${i}`, product_id: p._id, kind, url, position: i }, label);
        if (kind === "video" && KNOWN_404.test(url)) {
          insert("media_issues", { id: `issue-${p._id}-video-${i}`, owner_type: "product", owner_ref: p.slug, url,
            note: "Cloudinary answered 404 when checked on 2026-12-28. Reference kept as is; the owner must supply the original file.",
            recorded_at: "2026-12-28T00:00:00.000Z" }, label);
        }
      });
    }
  }

  for (const a of appointments) {
    const label = `appointment ${a._id}`; // never the customer's name: this text is printed
    if (!CITIES.includes(a.city)) blockers.push(`${label}: unknown city`);
    if (!STATUSES.includes(a.status)) blockers.push(`${label}: unknown status`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(a.preferredDate ?? "")) blockers.push(`${label}: preferred date is not YYYY-MM-DD`);
    if (!a.customerName || !a.phone || !a.preferredTime || !a.collection) blockers.push(`${label}: a required field is empty`);
    const linked = a.productId && productIds.has(a.productId);
    if (a.productId && !linked) warnings.push(`${label}: its product was deleted, the piece name is kept and the link is dropped`);
    insert("appointments", {
      id: a._id, legacy_id: a._id, customer_name: a.customerName, phone: a.phone, email: a.email, city: a.city,
      preferred_date: a.preferredDate, preferred_time: a.preferredTime, collection: a.collection, interested_piece: a.interestedPiece,
      product_id: linked ? a.productId : null, message: a.message, status: a.status, admin_notes: a.adminNotes ?? "",
      created_at: when(a.createdAt, label), updated_at: when(a.updatedAt ?? a.createdAt, label),
    }, label);
  }

  const main = homepage.filter((h) => h.key === "homepage_main");
  if (main.length > 1) blockers.push("homepage: more than one homepage_main document");
  if (!main.length) warnings.push("homepage: no saved content, the built-in texts will be shown");
  if (main.length === 1) {
    const { _id, key, updatedAt, ...content } = main[0];
    for (const url of JSON.stringify(content).match(/"\/uploads\/[^"]+"/g) ?? []) checkUrl(JSON.parse(url), "homepage");
    insert("homepage_content", { key: "homepage_main", content: JSON.stringify(content), updated_at: when(updatedAt, "homepage") }, "homepage");
  }
  return { sql: sql.join("\n") + "\n", counts, warnings, blockers };
}
