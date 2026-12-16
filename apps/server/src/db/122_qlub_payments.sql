-- Every payment Qlub has told us about (qlub.ts), by its own payment id: what stops one being recorded twice, where a tip is noted (it is
-- never part of the bill), and, when a payment could not go on its order, why (the guest has paid, so staff have to settle it).
CREATE TABLE IF NOT EXISTS qlub_payments (
  merchant_id  text NOT NULL,
  payment_id   text NOT NULL,
  order_id     text NOT NULL,
  outlet_id    text,
  amount_cents integer NOT NULL,
  tip_cents    integer NOT NULL DEFAULT 0,
  refused      text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, payment_id)
);
-- The bills staff released for payment, newest first: what is asked for each time a guest scans a table's code.
CREATE INDEX IF NOT EXISTS events_released ON events (merchant_id, outlet_id, server_seq) WHERE type = 'BillReleased';
