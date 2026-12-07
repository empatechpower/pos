-- Who checked a merchant's tax setup, and when (Contract Addendum 2.5: before a tax-registered merchant goes live its rate, per-item tax
-- classes, inclusive/exclusive setting and the tax on the service charge are verified by the merchant's accounting or tax adviser, and the
-- platform records who verified and when). Rows are only ever added: the newest is the current one, the rest are the history.
CREATE TABLE IF NOT EXISTS tax_verifications (
  id               bigserial PRIMARY KEY,
  merchant_id      text NOT NULL,
  verified_by      text NOT NULL,
  firm             text,
  verified_on      date NOT NULL,
  note             text,
  recorded_by      uuid,
  recorded_by_name text NOT NULL,
  recorded_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tax_verifications_merchant ON tax_verifications (merchant_id, recorded_at DESC);
