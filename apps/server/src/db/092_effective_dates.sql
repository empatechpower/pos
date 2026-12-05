-- Effective dates (TengSern, 5 Dec 2026). An item sold only between two moments (seasonal), and a price change that takes effect later.
-- Re-runnable: this file runs on every start.
ALTER TABLE products ADD COLUMN IF NOT EXISTS sell_from timestamptz;
ALTER TABLE products ADD COLUMN IF NOT EXISTS sell_until timestamptz;
CREATE TABLE IF NOT EXISTS price_changes (
  merchant_id  text        NOT NULL,
  id           text        NOT NULL,
  product_id   text        NOT NULL,
  pricebook_id text        NOT NULL,
  price_cents  integer     NOT NULL CHECK (price_cents >= 0),
  effective_at timestamptz NOT NULL,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, id)
);
