-- An item deleted from the menu leaves this small record behind, so past sales reports and receipts can still tell its category.
CREATE TABLE IF NOT EXISTS removed_products (
  merchant_id text NOT NULL,
  id          text NOT NULL,
  name        text NOT NULL,
  category    text NOT NULL,
  removed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, id)
);
