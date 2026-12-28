-- Smaller copies of uploaded images, and a reversible bin for files nothing uses any more.
ALTER TABLE media_assets ADD COLUMN variants TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(variants)); -- e.g. ["w480","w960","max"]
ALTER TABLE media_assets ADD COLUMN trashed_at TEXT; -- set = in the bin; the file itself is still in R2 and still served
