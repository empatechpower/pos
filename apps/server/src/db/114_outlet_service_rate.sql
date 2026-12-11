-- An outlet's own service charge rate, as a percentage (10 = 10%). NULL = it follows the brand's rate; 0 = no service charge here.
-- The brand's service charge switch stays the master: with it off, no outlet charges. An order keeps the rate it was opened with.
ALTER TABLE outlets ADD COLUMN IF NOT EXISTS service_rate_pct numeric(4,1);
