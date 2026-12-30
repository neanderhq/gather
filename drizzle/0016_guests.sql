-- Sharing by email. Someone can be in a workspace as a guest: only for the pages shared with them.
-- Guests have a status of their own, so everything that asks for an active member, also in an earlier version, leaves them out.
DO $$
DECLARE old text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'memberships'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%guest%') THEN RETURN; END IF;
  -- The rule has another name in databases made by the first version.
  FOR old IN SELECT conname FROM pg_constraint WHERE conrelid = 'memberships'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%deactivated%' LOOP
    EXECUTE format('ALTER TABLE memberships DROP CONSTRAINT %I', old);
  END LOOP;
  ALTER TABLE memberships ADD CONSTRAINT membership_status CHECK (status IN ('active','deactivated','guest'));
END $$;
-- People added to a page that otherwise follows the workspace or the page above. An earlier version ignores them.
ALTER TABLE page_grants ADD COLUMN IF NOT EXISTS additional boolean NOT NULL DEFAULT false;
-- A page shared with an address that is not in the workspace yet. With `invitation_id` it waits for that invitation to the workspace.
CREATE TABLE IF NOT EXISTS page_invitations (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(company_id),
  page_id uuid NOT NULL,
  email text NOT NULL,
  role text NOT NULL CONSTRAINT page_invitations_role CHECK (role IN ('editor','commenter','viewer')),
  token_hash text UNIQUE,
  share_token_hash text UNIQUE,
  share_token_ciphertext text,
  invitation_id text REFERENCES invitations(id),
  invited_by text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, page_id) REFERENCES pages(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, invited_by) REFERENCES memberships(company_id, user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS page_invitations_open_idx ON page_invitations (company_id, page_id, email) WHERE used_at IS NULL AND cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS page_invitations_email_idx ON page_invitations (email);
