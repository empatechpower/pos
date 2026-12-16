-- Money Qlub gave back (a refund or a chargeback) as Qlub told us, each once. A payment we refused can be given back too: then no order changes.
CREATE TABLE IF NOT EXISTS qlub_refunds (
  merchant_id  text NOT NULL,
  refund_id    text NOT NULL,
  payment_id   text NOT NULL,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  kind         text NOT NULL,
  reason       text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, refund_id)
);
CREATE INDEX IF NOT EXISTS qlub_refunds_payment ON qlub_refunds (merchant_id, payment_id);
-- Customers' orders sent to a payment page: looked through every half minute for the ones never paid.
CREATE INDEX IF NOT EXISTS events_online_payment ON events (merchant_id, created_at) WHERE type = 'OnlinePaymentStarted';
