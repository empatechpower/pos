-- How an outlet numbers its orders (TengSern, 28 Dec 2026): 'running' (a number that restarts each day) or 'phone' (the last 3 digits of
-- the customer's phone number). Not set: running.
ALTER TABLE outlets ADD COLUMN IF NOT EXISTS queue_style text;
