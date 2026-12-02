CREATE TABLE IF NOT EXISTS managed_identities (
  user_id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  tenant text NOT NULL,
  phase text NOT NULL CHECK (phase IN ('reserved', 'enrolled', 'importing', 'active')),
  registration_proof text,
  credential_epoch text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS managed_password_changes (
  user_id text PRIMARY KEY REFERENCES auth_users(id),
  verification_id text NOT NULL,
  expires_at timestamptz NOT NULL,
  credential_proof text NOT NULL
);
