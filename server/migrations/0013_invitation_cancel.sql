-- An invitation an administrator took back. Its link stops working and it is no longer listed.
ALTER TABLE invitations ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
