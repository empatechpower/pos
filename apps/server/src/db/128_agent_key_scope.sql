-- What an agent key may reach. 'full' is the agent role as it always was (menu, reports, credit to read, reprints).
-- 'menu' is the narrow key for an assistant that only answers menu questions and makes menu changes (Developer Brief v1, 12.3:
-- "grant exactly this"): add or change an item, read the sales report and the audit log, and nothing else.
ALTER TABLE agent_keys ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'full';
-- 'queue' is the Telegram merchant queue's agent: the 'menu' calls, and a change is accepted only for a request the merchant has
-- confirmed (auth.ts, queueChangeRefusal).
