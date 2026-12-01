-- Several merchants on one server (TengSern, 1 Dec 2026: needed before a grocery, and Soi19, can be put in). Every business table
-- already carries a merchant_id; this is the list of merchants and the web address each one is reached at. The server's first
-- merchant (the one in its configuration) needs no row: it answers every address that belongs to no other merchant.
CREATE TABLE IF NOT EXISTS merchants (
  id          text PRIMARY KEY,
  name        text NOT NULL,
  -- The code of its first outlet (more are added under Manager > Outlets).
  outlet_name text NOT NULL,
  -- fastServe (pay first, quick service), restaurant (pay after, tables) or delivery.
  mode        text NOT NULL DEFAULT 'fastServe',
  -- The address this merchant's staff and customers use, e.g. soi19.rezein.com. Lower case, no port.
  host        text NOT NULL UNIQUE,
  rewards     boolean NOT NULL DEFAULT false,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
