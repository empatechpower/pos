-- A bounce-back voucher on a tab's shared bill: it sits beside the wallet coupons (tab_coupons) but belongs to no member, so the member
-- columns may be empty, and the voucher (its code, promotion and who bears it) is kept on the row. Re-runnable: this file runs on every start.
ALTER TABLE tab_coupons ALTER COLUMN member_id DROP NOT NULL;
ALTER TABLE tab_coupons ALTER COLUMN member_coupon_id DROP NOT NULL;
ALTER TABLE tab_coupons ADD COLUMN IF NOT EXISTS voucher jsonb;
