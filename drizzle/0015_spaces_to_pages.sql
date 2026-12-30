-- Every team space becomes a main page with the pages of the space below it, in the same order.
-- Who can open a page does not change: a space that was limited hands its list of people and groups to its page.
-- The old rows stay. `page_id` names the page a space became, so running this again changes nothing.
ALTER TABLE spaces ADD COLUMN IF NOT EXISTS page_id uuid;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM spaces WHERE page_id IS NULL) THEN RETURN; END IF;
  -- Changes to sharing wait on the row of their workspace, so nobody changes access while it moves.
  LOCK TABLE companies IN EXCLUSIVE MODE;
  LOCK TABLE spaces, pages, page_grants IN SHARE ROW EXCLUSIVE MODE;

  CREATE TEMP TABLE space_pages ON COMMIT DROP AS
  SELECT s.company_id, s.id AS space_id, md5('space-page:' || s.company_id || ':' || s.id)::uuid AS page_id, s.name, s.created_by, s.created_at,
    -- A space that was put away comes back with its first page, so one that still has pages in use counts as in use.
    CASE WHEN EXISTS (SELECT 1 FROM pages p WHERE p.company_id = s.company_id AND p.space_id = s.id AND p.archived_at IS NULL) THEN NULL ELSE s.archived_at END AS archived_at,
    EXISTS (SELECT 1 FROM page_grants g WHERE g.company_id = s.company_id AND g.space_id = s.id) AS limited,
    COALESCE((SELECT max(p.position) FROM pages p WHERE p.company_id = s.company_id AND p.parent_id IS NULL AND p.space_id IS NULL), -1)
      + row_number() OVER (PARTITION BY s.company_id ORDER BY s.created_at, s.name) AS position
  FROM spaces s WHERE s.page_id IS NULL;

  INSERT INTO pages (id, company_id, space_id, parent_id, owner_id, title, slug, position, inherits, content, revision, archived_at, archived_root_id, created_at, updated_at, search_text)
  SELECT page_id, company_id, NULL, NULL, created_by, name,
    COALESCE(NULLIF(left(trim(BOTH '-' FROM regexp_replace(lower(name), '[^a-z0-9]+', '-', 'g')), 60), ''), 'untitled') || '-' || left(md5(space_id), 12),
    position, NOT limited, '[]'::jsonb, 1, archived_at, CASE WHEN archived_at IS NULL THEN NULL ELSE page_id END, created_at, created_at, ''
  FROM space_pages;
  INSERT INTO page_revisions (company_id, page_id, revision, content, author_id, created_at)
  SELECT company_id, page_id, 1, '[]'::jsonb, created_by, created_at FROM space_pages;
  INSERT INTO page_activity (id, company_id, page_id, actor_id, action, created_at, updated_at)
  SELECT md5('space-activity:' || page_id)::uuid, company_id, page_id, created_by, 'created', created_at, created_at FROM space_pages;
  INSERT INTO page_grants (id, company_id, page_id, principal_type, principal_id, role, created_at)
  SELECT md5('space-grant:' || g.id)::uuid, g.company_id, m.page_id, g.principal_type, g.principal_id, g.role, g.created_at
  FROM space_pages m JOIN page_grants g ON g.company_id = m.company_id AND g.space_id = m.space_id;

  -- Only the top pages of the space move. They keep `space_id`, so an older version of the app still applies the old rule to them.
  UPDATE pages p SET parent_id = m.page_id FROM space_pages m
  WHERE p.company_id = m.company_id AND p.space_id = m.space_id AND p.parent_id IS NULL;
  -- Put away, so an older version that is still running adds nothing to a space any more.
  UPDATE spaces s SET page_id = m.page_id, archived_at = COALESCE(s.archived_at, now()) FROM space_pages m
  WHERE s.company_id = m.company_id AND s.id = m.space_id;
  DROP TABLE space_pages;
END $$;
-- The page decides now. An older version that is still running during the update must not report a list of people as saved that nobody follows.
CREATE OR REPLACE FUNCTION refuse_former_space_grant() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM spaces s WHERE s.company_id = NEW.company_id AND s.id = NEW.space_id AND s.page_id IS NOT NULL) THEN
    RAISE EXCEPTION 'This space is a page now. Change who can open the page instead.';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER page_grants_former_space BEFORE INSERT ON page_grants
  FOR EACH ROW WHEN (NEW.space_id IS NOT NULL) EXECUTE FUNCTION refuse_former_space_grant();
