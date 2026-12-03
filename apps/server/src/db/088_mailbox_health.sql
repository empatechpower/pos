-- A payment mailbox that stops signing in (password changed, access removed): from when, how many reads in a row failed, and when
-- managers were told, so they are told once per problem and once more when it is fixed. Re-runnable: this file runs on every start.
ALTER TABLE mailboxes ADD COLUMN IF NOT EXISTS failing_since timestamptz;
ALTER TABLE mailboxes ADD COLUMN IF NOT EXISTS fail_count integer NOT NULL DEFAULT 0;
ALTER TABLE mailboxes ADD COLUMN IF NOT EXISTS alerted_at timestamptz;
