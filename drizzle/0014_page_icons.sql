-- The small sign of a page: one emoji, or a named icon with its color. Empty means the usual document sign.
ALTER TABLE pages ADD COLUMN IF NOT EXISTS icon text;
ALTER TABLE public_page_snapshots ADD COLUMN IF NOT EXISTS icon text;
