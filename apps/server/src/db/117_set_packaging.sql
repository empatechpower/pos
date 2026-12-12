-- Whose containers a set (combo) carries on take-away, the merchant's choice for each set (TengSern, 12 Dec 2026):
-- 'set' = the set's own container only (the default), 'parts' = its parts' containers only, 'both' = all of them.
ALTER TABLE products ADD COLUMN IF NOT EXISTS set_packaging text NOT NULL DEFAULT 'set';
