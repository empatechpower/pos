-- One row per promotion per order it applied to (Promotion Engine handbook: usage limits per customer and in total). Kept in step with
-- the order: a cancelled or voided order's rows are removed. Re-runnable: this file runs on every start.
CREATE TABLE IF NOT EXISTS promotion_redemptions (
  merchant_id  text        NOT NULL,
  order_id     text        NOT NULL,
  promotion_id text        NOT NULL,
  member_id    text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, order_id, promotion_id)
);
CREATE INDEX IF NOT EXISTS promotion_redemptions_promo ON promotion_redemptions (merchant_id, promotion_id);
