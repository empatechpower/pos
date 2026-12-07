-- A customer's own order pages (status, cancel, change table, pay) open with the order's id AND a random key together, never the id alone
-- (specification section 17, approved 3 Nov 2026). This table keeps only the key's hash. An order placed before this table existed has no row and
-- stays reachable by its id, so nobody's open order page breaks on the day this arrives.
CREATE TABLE IF NOT EXISTS shop_order_keys (
  merchant_id text NOT NULL,
  order_id    text NOT NULL,
  key_hash    text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, order_id)
);
