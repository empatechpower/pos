-- Message Style Addendum to Developer Brief v1.3 (TengSern, 25 Dec 2026): the reference a merchant sees is R + month/day + that shop's
-- counter for the day (R1225023), not the running REQ number. It is unique within a merchant and a day only, so request_id stays the
-- key of the queue, its audit log and every call; reference_day keeps the full date with its year.
ALTER TABLE mq_requests ADD COLUMN IF NOT EXISTS reference text;
ALTER TABLE mq_requests ADD COLUMN IF NOT EXISTS reference_day date;
CREATE UNIQUE INDEX IF NOT EXISTS mq_requests_reference ON mq_requests (merchant_id, reference_day, reference) WHERE reference IS NOT NULL;
-- The last number given out to a shop on a day (the day of the shop's own clock).
CREATE TABLE IF NOT EXISTS mq_reference_days (
  merchant_id text NOT NULL REFERENCES mq_merchants (merchant_id),
  day         date NOT NULL,
  last        integer NOT NULL,
  PRIMARY KEY (merchant_id, day)
);
