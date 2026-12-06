-- Who bears a bounce-back voucher when it is used: the supplier's share in percent (100 = all), and the supplier's name. Frozen when the
-- voucher is issued, from its promotion. Re-runnable: this file runs on every start.
ALTER TABLE promo_vouchers ADD COLUMN IF NOT EXISTS supplier_pct numeric;
ALTER TABLE promo_vouchers ADD COLUMN IF NOT EXISTS funder_name  text;
