-- Stamps a tab gave, so a refund after the tab is settled can take them back (Contract Addendum 6.5: a refund after settlement reverses
-- the credited rewards, one reversal per original credit). `payment_ids` are the payments the stamp was earned on: the payer's own, or
-- every payment when the Host got the stamp for the whole tab or the card is tied to items.
CREATE TABLE IF NOT EXISTS tab_stamp_credits (
  id              bigserial PRIMARY KEY,
  tab_id          uuid NOT NULL,
  participant_id  text NOT NULL,
  member_id       text NOT NULL,
  units           integer NOT NULL,
  min_paid_cents  integer NOT NULL DEFAULT 0,
  payment_ids     jsonb NOT NULL DEFAULT '[]'::jsonb,
  reversed_at     timestamptz
);
CREATE INDEX IF NOT EXISTS tab_stamp_credits_tab ON tab_stamp_credits (tab_id);
