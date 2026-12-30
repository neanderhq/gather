-- A person's own settings: picture, which emails they want and the workspace they used last.
CREATE TABLE IF NOT EXISTS user_preferences (
  user_id text PRIMARY KEY REFERENCES auth_users(id),
  picture_key text,
  picture_base64 text,
  mention_email boolean NOT NULL DEFAULT true,
  review_email boolean NOT NULL DEFAULT true,
  last_company_id text
);
-- The workspace's logo. The key is a random address, so an invitation email can show it.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS logo_key text;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS logo_base64 text;
-- A space that is no longer used. Its archived pages stay and bring it back when they are restored.
ALTER TABLE spaces ADD COLUMN IF NOT EXISTS archived_at timestamptz;
-- The public link can be copied again. Links made before this stay public but cannot be shown.
ALTER TABLE public_page_snapshots ADD COLUMN IF NOT EXISTS token_ciphertext text;
ALTER TABLE public_page_snapshots ADD COLUMN IF NOT EXISTS updated_at timestamptz;
