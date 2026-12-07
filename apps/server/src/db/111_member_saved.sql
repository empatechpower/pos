-- What a member saved for next time: how they like to pay (the kind only, never a card) and their addresses (specification 9.5: one
-- source of truth per member, read by the summary, the payment step and the account screen). Kept with the member, so it follows them
-- to another phone.
ALTER TABLE members ADD COLUMN IF NOT EXISTS saved jsonb NOT NULL DEFAULT '{}'::jsonb;
