-- TengSern, 31 Dec 2026: a Reply to a request must not start a second request that knows nothing of the first. A Reply to a request
-- that is waiting or being prepared is added to it (no new column). A Reply to one that is answered or closed is a new request, and
-- what the earlier one was goes along with it here, for the agent to read as context.
ALTER TABLE mq_requests ADD COLUMN IF NOT EXISTS reply_to jsonb;
