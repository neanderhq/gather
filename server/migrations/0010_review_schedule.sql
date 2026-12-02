CREATE TABLE IF NOT EXISTS review_sweep_cursor (
  id integer PRIMARY KEY CHECK (id = 1),
  last_page_id uuid
);
--> statement-breakpoint
INSERT INTO review_sweep_cursor (id) VALUES (1) ON CONFLICT DO NOTHING;
