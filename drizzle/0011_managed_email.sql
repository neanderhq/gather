CREATE TABLE IF NOT EXISTS managed_email_jobs (
  key text PRIMARY KEY,
  kind text NOT NULL,
  subject_ref text NOT NULL,
  payload text,
  status text NOT NULL DEFAULT 'pending',
  expires_at timestamptz NOT NULL,
  next_at timestamptz NOT NULL DEFAULT now(),
  provider_message_id text,
  error_code text,
  retry_at timestamptz
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS managed_email_jobs_due ON managed_email_jobs (next_at, key)
  WHERE status IN ('pending', 'submitting', 'queued', 'uncertain');
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS managed_email_jobs_subject ON managed_email_jobs (kind, subject_ref);
