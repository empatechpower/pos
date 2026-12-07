-- Loyalty rules the merchant sets (TengSern, 17 Nov 2026): points that lapse, stamp cards that lapse, vouchers for named items.
-- Points written off because they lapsed are their own kind of entry.
ALTER TABLE points_entries DROP CONSTRAINT IF EXISTS points_entries_kind_check;
ALTER TABLE points_entries ADD CONSTRAINT points_entries_kind_check CHECK (kind IN ('welcome','earn','redeem','refund','adjust','reversal','expire'));
-- When the card was last stamped: a card left alone for longer than the merchant allows starts again.
ALTER TABLE member_stamps ADD COLUMN IF NOT EXISTS last_at timestamptz;
-- A voucher may be good only for named items or categories (empty = anything).
ALTER TABLE member_coupons ADD COLUMN IF NOT EXISTS product_ids jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE member_coupons ADD COLUMN IF NOT EXISTS categories jsonb NOT NULL DEFAULT '[]'::jsonb;
