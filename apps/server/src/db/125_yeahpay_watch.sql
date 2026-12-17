-- What YeahPay still owes us an answer on: a payment a customer went to make, or a refund it is still working on. The server asks until it knows,
-- so a message that never arrives cannot leave a paid order unpaid, or a failed refund looking done.
CREATE TABLE IF NOT EXISTS yeahpay_watch (
  merchant_id text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('pay','refund')),
  ref         text NOT NULL,                 -- our own reference for the payment, or for the refund
  order_id    text,
  leshua_id   text,                          -- YeahPay's order number (refunds)
  refund_id   text,                          -- the refund on our order, when it is one staff made
  amount_cents integer,
  created_at  timestamptz NOT NULL DEFAULT now(),
  next_at     timestamptz NOT NULL DEFAULT now(),
  done        text,                          -- how it ended; NULL = still asking
  PRIMARY KEY (merchant_id, kind, ref)
);
CREATE INDEX IF NOT EXISTS yeahpay_watch_due ON yeahpay_watch (merchant_id, next_at) WHERE done IS NULL;
