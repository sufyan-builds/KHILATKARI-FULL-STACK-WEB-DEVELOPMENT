-- One row for every object in the bucket: originals and smaller copies. The storage limit is checked against this table.
-- A row is written BEFORE the object ('pending'), so an upload that dies half-way is still counted and can be found again.
CREATE TABLE media_objects (
  r2_key     TEXT PRIMARY KEY,
  asset_key  TEXT NOT NULL,                 -- the original this object belongs to (its own key for an original)
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  state      TEXT NOT NULL CHECK (state IN ('pending','stored')),
  claim      TEXT NOT NULL DEFAULT '',      -- which request holds a pending row
  created_at TEXT NOT NULL
);
CREATE INDEX idx_media_objects_asset ON media_objects(asset_key);
CREATE INDEX idx_media_objects_pending ON media_objects(created_at) WHERE state = 'pending';

INSERT INTO media_objects (r2_key, asset_key, size_bytes, state, created_at)
  SELECT r2_key, r2_key, size_bytes, 'stored', created_at FROM media_assets;
-- The size of existing copies was never recorded. Count the largest size a copy can have until the next reconciliation reads the real one.
INSERT INTO media_objects (r2_key, asset_key, size_bytes, state, created_at)
  SELECT 'variants/' || a.r2_key || '/' || v.value, a.r2_key, 5242880, 'stored', a.created_at FROM media_assets a, json_each(a.variants) v WHERE true
  ON CONFLICT(r2_key) DO NOTHING;
