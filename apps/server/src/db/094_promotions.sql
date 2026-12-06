-- Promotions (Rezein Promotion Engine handbook, 6 Dec 2026). One row per promotion; its conditions, reward, stacking, funder and dates are
-- the engine's own shape (core promotions.ts), kept whole. They travel to the tills with the catalogue. Re-runnable: this file runs on every start.
CREATE TABLE IF NOT EXISTS promotions (
  merchant_id text        NOT NULL,
  id          text        NOT NULL,
  data        jsonb       NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, id)
);
