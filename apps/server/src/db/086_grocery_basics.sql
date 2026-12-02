-- Grocery basics (TengSern, 1 Dec 2026: "are we ready to handle grocery"): what an item cost the shop, and a level of stock at which
-- to warn. Bulk import of items uses these and the tables that were already here.

-- What the shop pays for one unit of an item. Kept apart from the menu on purpose: the menu is read by customers' phones, and a
-- shop's costs are nobody's business but its own. Only staff who manage the menu or read reports see it.
CREATE TABLE IF NOT EXISTS product_costs (
  merchant_id text NOT NULL,
  product_id  text NOT NULL,
  cost_cents  integer NOT NULL CHECK (cost_cents >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, product_id)
);

-- Warn when a stock item is at or below this many. NULL = never warn.
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS low_level integer;

-- A stock item that is low at an outlet, from the moment it went low until it is above its level again. One warning per time it
-- goes low, not one per sale.
CREATE TABLE IF NOT EXISTS stock_low_alerts (
  merchant_id text NOT NULL,
  outlet_id   text NOT NULL,
  item_id     text NOT NULL,
  on_hand     integer NOT NULL,
  alerted_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, outlet_id, item_id)
);
