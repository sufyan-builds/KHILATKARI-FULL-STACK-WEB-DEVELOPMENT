-- Remembers which starting data was loaded. seed/seed.sql checks it, so running the seed a second time changes nothing
-- and cannot bring back a product or category that was deleted in the admin panel.
CREATE TABLE seed_runs (
  name       TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
