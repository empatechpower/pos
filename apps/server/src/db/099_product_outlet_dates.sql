-- An item's own sale dates at one outlet (TengSern, 6 Dec 2026: "different outlet manages their own inventory and effective dates").
-- A row replaces the brand's dates for that item at that outlet; no end date = sold there from the start date on, with no end.
-- Re-runnable: this file runs on every start.
CREATE TABLE IF NOT EXISTS product_outlet_dates (
  merchant_id text NOT NULL,
  product_id text NOT NULL,
  outlet_id text NOT NULL,
  sell_from timestamptz,
  sell_until timestamptz,
  PRIMARY KEY (merchant_id, product_id, outlet_id)
);
