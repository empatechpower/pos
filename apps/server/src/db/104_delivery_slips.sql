-- Delivery orders entered from a photo of the platform's slip or screen (Q&A H-2). The photo itself is never kept: only what was read
-- from it, with no customer details. A slip waits here until a till loads it into an order, so a person always checks it first.
CREATE TABLE IF NOT EXISTS delivery_slips (
  id            text PRIMARY KEY,
  merchant_id   text NOT NULL,
  outlet_id     text,                       -- null: sent by Telegram, any till of the shop may take it
  source        text NOT NULL CHECK (source IN ('pos','telegram')),
  platform      text,
  reference     text,
  ref_key       text,                       -- platform + reference, tidied, for spotting the same slip twice
  read          jsonb NOT NULL,
  state         text NOT NULL DEFAULT 'WAITING' CHECK (state IN ('WAITING','USED','DISMISSED')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    text,
  used_at       timestamptz,
  used_by       text,
  used_order_id text
);
CREATE INDEX IF NOT EXISTS delivery_slips_waiting ON delivery_slips (merchant_id, state, created_at DESC);
CREATE INDEX IF NOT EXISTS delivery_slips_ref ON delivery_slips (merchant_id, ref_key) WHERE ref_key IS NOT NULL;
