-- KhilatKari D1 schema, migration 0001.
-- Replaces the MongoDB collections: products, categories, appointments, admins, homepage_content.
-- All ids are TEXT (UUID). `legacy_id` keeps the original Mongo ObjectId so a future,
-- approved import can be re-run idempotently and cross-checked.
-- Timestamps are ISO-8601 UTC strings.

PRAGMA foreign_keys = ON;

CREATE TABLE admins (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,              -- v1$<HMAC-SHA256(AUTH_PEPPER, browser PBKDF2 proof)>, see src/security.ts
  created_at    TEXT NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,              -- SHA-256 of the cookie value; the raw token is never stored
  admin_id   TEXT NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);
CREATE INDEX idx_sessions_admin ON sessions(admin_id);

CREATE TABLE rate_limits (
  key          TEXT PRIMARY KEY,            -- e.g. "login:ip:1.2.3.4"
  window_start INTEGER NOT NULL,            -- unix seconds
  count        INTEGER NOT NULL
);

CREATE TABLE categories (
  id                   TEXT PRIMARY KEY,
  legacy_id            TEXT UNIQUE,
  name                 TEXT NOT NULL COLLATE NOCASE UNIQUE,
  slug                 TEXT NOT NULL UNIQUE,
  description          TEXT,
  cover_image          TEXT,                -- URL: legacy Cloudinary / /images/... / /media/<r2-key>
  image_zoom           REAL NOT NULL DEFAULT 1.0 CHECK (image_zoom BETWEEN 0.5 AND 3.0),
  image_pos_x          REAL NOT NULL DEFAULT 50.0 CHECK (image_pos_x BETWEEN 0 AND 100),
  image_pos_y          REAL NOT NULL DEFAULT 0.0  CHECK (image_pos_y BETWEEN 0 AND 100),
  featured_on_homepage INTEGER NOT NULL DEFAULT 0 CHECK (featured_on_homepage IN (0,1)),
  homepage_description TEXT,
  homepage_order       INTEGER NOT NULL DEFAULT 0,
  display_order        INTEGER NOT NULL DEFAULT 0,
  is_active            INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);
CREATE INDEX idx_categories_display ON categories(is_active, display_order, name);
CREATE INDEX idx_categories_homepage ON categories(featured_on_homepage, is_active, homepage_order);

CREATE TABLE products (
  id                 TEXT PRIMARY KEY,
  legacy_id          TEXT UNIQUE,
  slug               TEXT NOT NULL UNIQUE,
  name               TEXT NOT NULL,
  category_id        TEXT NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  description        TEXT,
  price              REAL CHECK (price IS NULL OR price >= 0),
  price_display_mode TEXT NOT NULL DEFAULT 'price_on_request'
                     CHECK (price_display_mode IN ('fixed_price','price_on_request')),
  fabric             TEXT,
  craftsmanship      TEXT,
  color              TEXT,
  occasion           TEXT,
  sizes              TEXT NOT NULL DEFAULT '["Free Size"]',   -- JSON array of strings
  featured           INTEGER NOT NULL DEFAULT 0 CHECK (featured IN (0,1)),
  available          INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0,1)),
  availability       TEXT NOT NULL DEFAULT 'Available'
                     CHECK (availability IN ('Available','Reserved','Sold','Archived')),
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE INDEX idx_products_category ON products(category_id);
CREATE INDEX idx_products_listing ON products(available, created_at DESC);
CREATE INDEX idx_products_featured ON products(featured, available);

-- One row per image/video of a product, ordered by position.
-- `url` is stored verbatim so legacy Cloudinary URLs survive the import unchanged.
CREATE TABLE product_media (
  id         TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('image','video')),
  url        TEXT NOT NULL,
  position   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_product_media_product ON product_media(product_id, kind, position);

-- Objects the Worker itself wrote to R2 (admin uploads). Legacy Cloudinary media is not listed here.
CREATE TABLE media_assets (
  id            TEXT PRIMARY KEY,
  r2_key        TEXT NOT NULL UNIQUE,
  content_type  TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL CHECK (size_bytes > 0),
  original_name TEXT,
  uploaded_by   TEXT REFERENCES admins(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL
);

-- Known-bad media references we must not silently drop or "fix".
CREATE TABLE media_issues (
  id          TEXT PRIMARY KEY,
  owner_type  TEXT NOT NULL,                -- 'product' | 'homepage' | 'category'
  owner_ref   TEXT NOT NULL,                -- slug or key
  url         TEXT NOT NULL,
  note        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'unresolved' CHECK (status IN ('unresolved','resolved')),
  recorded_at TEXT NOT NULL
);

CREATE TABLE appointments (
  id               TEXT PRIMARY KEY,
  legacy_id        TEXT UNIQUE,
  customer_name    TEXT NOT NULL,
  phone            TEXT NOT NULL,
  email            TEXT,
  city             TEXT NOT NULL CHECK (city IN ('Lahore','Islamabad','Rawalpindi','Peshawar')),
  preferred_date   TEXT NOT NULL CHECK (preferred_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  preferred_time   TEXT NOT NULL,
  collection       TEXT NOT NULL,           -- category *name* at time of booking (kept in sync on rename)
  interested_piece TEXT,
  product_id       TEXT REFERENCES products(id) ON DELETE SET NULL,
  message          TEXT,
  status           TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending','contacted','confirmed','completed','cancelled','rescheduled')),
  admin_notes      TEXT NOT NULL DEFAULT '',
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX idx_appointments_status ON appointments(status);
CREATE INDEX idx_appointments_city ON appointments(city);
CREATE INDEX idx_appointments_created ON appointments(created_at DESC);
CREATE INDEX idx_appointments_date ON appointments(preferred_date);

-- Homepage / About / Collections-page CMS content. A single JSON document is deliberate:
-- it is edited and published as one unit (with optimistic concurrency on updated_at),
-- exactly like the legacy single Mongo document.
CREATE TABLE homepage_content (
  key        TEXT PRIMARY KEY CHECK (key = 'homepage_main'),
  content    TEXT NOT NULL CHECK (json_valid(content)),
  updated_at TEXT NOT NULL
);
