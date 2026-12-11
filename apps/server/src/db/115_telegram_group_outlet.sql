-- A Telegram group can be for one outlet: it then gets that outlet's alerts and its own end-of-day sales, and nothing about the
-- brand's other outlets. NULL = the brand's group, which gets everything (as before). The outlet is chosen when the link code is made.
ALTER TABLE telegram_groups ADD COLUMN IF NOT EXISTS outlet_id text;
ALTER TABLE telegram_codes  ADD COLUMN IF NOT EXISTS outlet_id text;
