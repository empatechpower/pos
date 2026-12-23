-- The merchant queue's watcher (Developer Brief v1.2, 10.2 and 12.2). The watcher is a script on the agent's side that cannot hold
-- the agent's token, so the server tells it one number, the revision (merchantQueue.ts, revision): it changes when work is queued or
-- a request becomes stuck, and at no other time. For that the server must know when a request last became "queued": on arrival,
-- after the merchant's Confirm, after a follow-up. updated_at will not do, because other writes (the bot recording what it has
-- sent) move it too.
ALTER TABLE mq_requests ADD COLUMN IF NOT EXISTS queued_at timestamptz;
UPDATE mq_requests SET queued_at = updated_at WHERE queued_at IS NULL;
-- The number must never go back when a stuck request is picked up again, or the watcher would see a "change" with no work behind
-- it. So a claim writes down the number the request had reached while it waited.
ALTER TABLE mq_requests ADD COLUMN IF NOT EXISTS wake_mark timestamptz;
