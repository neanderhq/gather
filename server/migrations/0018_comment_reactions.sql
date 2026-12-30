-- Emoji on a comment: one per person and emoji. They go with the comment. `seen_at` is when the author of the comment read about it.
-- Nothing that exists changes, and an earlier version ignores the table.
CREATE UNIQUE INDEX IF NOT EXISTS comment_messages_company_idx ON comment_messages (company_id, id);
CREATE TABLE IF NOT EXISTS comment_reactions (
  company_id text NOT NULL,
  message_id uuid NOT NULL,
  user_id text NOT NULL,
  emoji text NOT NULL CONSTRAINT comment_reactions_emoji CHECK (length(emoji) BETWEEN 1 AND 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  seen_at timestamptz,
  PRIMARY KEY (message_id, user_id, emoji),
  FOREIGN KEY (company_id, message_id) REFERENCES comment_messages(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, user_id) REFERENCES memberships(company_id, user_id)
);
