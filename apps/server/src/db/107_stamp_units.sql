-- How many stamps an order put on the member's card, so a refund after payment can take exactly those back (contract addendum 6.5).
ALTER TABLE member_orders ADD COLUMN IF NOT EXISTS stamp_units integer NOT NULL DEFAULT 0;
