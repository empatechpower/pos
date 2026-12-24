-- Voice notes in the merchant queue (TengSern, 24 Dec 2026: a merchant may speak to the bot as on WhatsApp). The bot keeps the
-- recording here; the agent fetches it with its own token, turns it into text itself, and works that text exactly like a typed
-- request. What the agent heard is written back with its proposal or result, so the merchant sees it.
CREATE TABLE IF NOT EXISTS mq_request_voice (
  request_id          text NOT NULL REFERENCES mq_requests (request_id),
  telegram_message_id bigint NOT NULL,
  mime                text NOT NULL,
  duration_seconds    integer NOT NULL,
  bytes               bytea NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (request_id, telegram_message_id)
);
-- On the request itself: that its first message was spoken (not the recording), and what the agent last said it heard.
ALTER TABLE mq_requests ADD COLUMN IF NOT EXISTS voice jsonb;
ALTER TABLE mq_requests ADD COLUMN IF NOT EXISTS heard text;
