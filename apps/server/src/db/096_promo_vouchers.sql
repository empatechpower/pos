-- Bounce-back vouchers (Promotion Engine handbook, tests I and K2): one row per voucher a paid order earned. Used once; voided with the
-- bill that earned it. Re-runnable: this file runs on every start.
CREATE TABLE IF NOT EXISTS promo_vouchers (
  merchant_id   text        NOT NULL,
  code          text        NOT NULL,
  promotion_id  text        NOT NULL,
  name          text,
  order_id      text        NOT NULL,
  amount_cents  integer     NOT NULL CHECK (amount_cents > 0),
  valid_from    timestamptz NOT NULL,
  valid_to      timestamptz NOT NULL,
  max_redeem    integer,
  status        text        NOT NULL DEFAULT 'issued',
  used_order_id text,
  used_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, code)
);
ALTER TABLE promo_vouchers DROP CONSTRAINT IF EXISTS promo_vouchers_status_check;
ALTER TABLE promo_vouchers ADD CONSTRAINT promo_vouchers_status_check CHECK (status IN ('issued','used','voided'));
CREATE UNIQUE INDEX IF NOT EXISTS promo_vouchers_order ON promo_vouchers (merchant_id, order_id, promotion_id);
CREATE INDEX IF NOT EXISTS promo_vouchers_used ON promo_vouchers (merchant_id, used_order_id);
