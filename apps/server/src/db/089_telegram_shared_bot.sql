-- One shared Rezein bot for every merchant, each merchant with its own group (QA E-3, TengSern 10 Nov 2026). Re-runnable: this file
-- runs on every start.
-- A Telegram group a merchant's alerts go to, linked from the group with a one-time code made in that merchant's back office.
CREATE TABLE IF NOT EXISTS telegram_groups (
  merchant_id text   NOT NULL,
  chat_id     bigint NOT NULL,
  title       text,
  linked_by   uuid   REFERENCES staff(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, chat_id)
);
-- Someone linked to several merchants talks to one of them at a time: the one chosen with /shop.
CREATE TABLE IF NOT EXISTS telegram_current (
  telegram_id bigint PRIMARY KEY,
  merchant_id text   NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
-- Codes now also link a group ('group').
ALTER TABLE telegram_codes DROP CONSTRAINT IF EXISTS telegram_codes_kind_check;
ALTER TABLE telegram_codes ADD CONSTRAINT telegram_codes_kind_check CHECK (kind IN ('link','web','group'));
