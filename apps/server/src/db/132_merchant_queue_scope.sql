-- Developer Brief v1.3 (24 Dec 2026), D14: open scope, tracked. Every request carries the category the agent gave it, and whether it
-- is suspected very high risk (8.3, 13.8, 13.9). alerted_at is when the bot posted the alert to the admin channel.
ALTER TABLE mq_requests ADD COLUMN IF NOT EXISTS category text;
ALTER TABLE mq_requests ADD COLUMN IF NOT EXISTS risk_flag boolean NOT NULL DEFAULT false;
ALTER TABLE mq_requests ADD COLUMN IF NOT EXISTS risk_reasons jsonb;
ALTER TABLE mq_requests ADD COLUMN IF NOT EXISTS alerted_at timestamptz;
-- How many reasons the last alert showed: a reason added later (13.9: "again at proposal time") is alerted too, once.
ALTER TABLE mq_requests ADD COLUMN IF NOT EXISTS alerted_reasons integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS mq_requests_risk ON mq_requests (request_id) WHERE risk_flag;
