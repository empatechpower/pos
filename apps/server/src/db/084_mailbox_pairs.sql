-- Two mailboxes for one outlet's bank alerts (TengSern, 2 Dec 2026: Gmail and Outlook, "so we can afford to sustain throughout an
-- outage"). Both are read all the time. The danger is counting one payment twice: UOB's alert carries no transaction number of its
-- own, so an alert was known by the email it came in, and the same alert in two mailboxes is two emails.
--
-- From the moment a mailbox becomes one of a pair, an alert with no bank number is known by what it says (account, amount, the bank's
-- time, its remarks) and by which one of those it is in that mailbox (first, second...). The first such alert in one mailbox and the
-- first in the other are the same payment; two real payments that read the same are the first and second in each.
ALTER TABLE mailboxes ADD COLUMN IF NOT EXISTS pair_since timestamptz;

-- Which one each email was, per mailbox. Kept, so the count never depends on how far back a mailbox is read.
CREATE TABLE IF NOT EXISTS alert_sightings (
  merchant_id text NOT NULL,
  mailbox_id  uuid NOT NULL,
  email_id    text NOT NULL,
  fingerprint text NOT NULL,
  occurrence  integer NOT NULL,
  seen_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, mailbox_id, email_id)
);
CREATE INDEX IF NOT EXISTS alert_sightings_fp ON alert_sightings (merchant_id, mailbox_id, fingerprint);
