-- The Telegram merchant queue (Developer Brief v1, 21 Dec 2026): a merchant's question or change request waits here until the company's
-- AI agent collects it, and the agent's answer waits here until the bot delivers it. The queue is the single record of every request.
-- The brief's tables are named merchants / allowed_users / requests / audit_log; this database already has a merchants and an audit_log
-- table of its own, so the queue's tables carry the prefix mq_. The field names are the brief's, unchanged.

-- Who the queue may work for. Phase 1 knows one environment only: there is no 'live' value to switch to (brief 13.6).
CREATE TABLE IF NOT EXISTS mq_merchants (
  merchant_id  text PRIMARY KEY,
  display_name text NOT NULL,
  environment  text NOT NULL DEFAULT 'demo' CHECK (environment = 'demo'),
  rezein_ref   text NOT NULL
);

-- The allowlist: the only definition of who may use the bot, and for which one merchant (brief 15.1).
CREATE TABLE IF NOT EXISTS mq_allowed_users (
  telegram_user_id bigint PRIMARY KEY,
  merchant_id      text NOT NULL REFERENCES mq_merchants (merchant_id),
  role             text NOT NULL CHECK (role IN ('merchant','tester','owner')),
  display_name     text NOT NULL,
  active           boolean NOT NULL DEFAULT true
);

CREATE SEQUENCE IF NOT EXISTS mq_request_seq;

-- The queue itself.
CREATE TABLE IF NOT EXISTS mq_requests (
  request_id          text PRIMARY KEY,                -- REQ-000123, shown to the merchant in every message
  source              text NOT NULL DEFAULT 'telegram' CHECK (source = 'telegram'),
  merchant_id         text NOT NULL REFERENCES mq_merchants (merchant_id),   -- from the allowlist, never from the message
  telegram_user_id    bigint NOT NULL,
  telegram_chat_id    bigint NOT NULL,
  telegram_message_id bigint NOT NULL,
  telegram_update_id  bigint NOT NULL UNIQUE,          -- Telegram may deliver an update twice: the second creates nothing
  type                text NOT NULL DEFAULT 'unknown' CHECK (type IN ('question','change_request','unknown')),
  phase               text NOT NULL DEFAULT 'prepare' CHECK (phase IN ('prepare','execute')),
  status              text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','processing','done','needs_info','awaiting_confirmation','cancelled','expired','failed','delivered')),
  message_text        text NOT NULL,
  followups           jsonb NOT NULL DEFAULT '[]',
  proposal            jsonb,
  merchant_decision   text NOT NULL DEFAULT 'none' CHECK (merchant_decision IN ('none','confirmed','cancelled')),
  confirmation_expires_at timestamptz,
  result              jsonb,
  claim_token         text,
  claimed_at          timestamptz,
  attempts            integer NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  delivered_at        timestamptz,
  -- How the bot learns of every state the merchant must see (brief 10.1): each such state raises notify_seq, and the bot records the
  -- one it has sent in notified_seq. A restart loses nothing: whatever is still ahead is sent then.
  notify_seq          integer NOT NULL DEFAULT 0,
  notified_seq        integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS mq_requests_status ON mq_requests (status, created_at);
CREATE INDEX IF NOT EXISTS mq_requests_user ON mq_requests (telegram_user_id, created_at);

-- Every state change and every refusal. Rows are only ever added (brief 8.6): the database itself refuses a change or a removal.
CREATE TABLE IF NOT EXISTS mq_audit_log (
  id         bigserial PRIMARY KEY,
  request_id text,
  at         timestamptz NOT NULL DEFAULT now(),
  actor      text NOT NULL CHECK (actor IN ('bot','watcher','agent','merchant','system')),
  event      text NOT NULL,
  detail     jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS mq_audit_log_request ON mq_audit_log (request_id, id);
CREATE OR REPLACE FUNCTION mq_audit_log_keep() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'mq_audit_log is append-only';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS mq_audit_log_no_change ON mq_audit_log;
CREATE TRIGGER mq_audit_log_no_change BEFORE UPDATE OR DELETE ON mq_audit_log FOR EACH ROW EXECUTE FUNCTION mq_audit_log_keep();
DROP TRIGGER IF EXISTS mq_audit_log_no_truncate ON mq_audit_log;
CREATE TRIGGER mq_audit_log_no_truncate BEFORE TRUNCATE ON mq_audit_log FOR EACH STATEMENT EXECUTE FUNCTION mq_audit_log_keep();

-- The bot's own record of what it has sent on Telegram for a request: the acknowledgement, and later each proposal, question and result.
-- It is written after Telegram has confirmed the sending, so a restart sends what is missing and nothing twice. The Telegram message
-- number lets a merchant's reply be matched to the request it answers.
CREATE TABLE IF NOT EXISTS mq_bot_messages (
  request_id          text NOT NULL REFERENCES mq_requests (request_id),
  kind                text NOT NULL,          -- ack, proposal, question, result, ...
  seq                 integer NOT NULL DEFAULT 0,   -- the request's notify_seq it was sent for (0 for the acknowledgement)
  telegram_chat_id    bigint NOT NULL,
  telegram_message_id bigint NOT NULL,
  sent_at             timestamptz NOT NULL DEFAULT now(),
  buttons_off         boolean NOT NULL DEFAULT false,   -- a proposal's Confirm / Cancel buttons have been taken off again
  PRIMARY KEY (request_id, kind, seq)
);
CREATE INDEX IF NOT EXISTS mq_bot_messages_chat ON mq_bot_messages (telegram_chat_id, telegram_message_id);
