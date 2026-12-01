-- Printing by handshake, and no rerouting by itself (TengSern, 1 Dec 2026): a ticket is printed only when the printer says so; otherwise
-- the cashier is interrupted and decides (retry, ignore for a short while, send to another printer, clear). The message stays in the
-- till's alert inbox until it is cleared. This replaces the automatic move to a backup printer (developer package C-4).

-- The printer answers status requests, so the hub can wait for it to confirm each ticket. Off for an old printer that cannot.
ALTER TABLE printers ADD COLUMN IF NOT EXISTS handshake boolean NOT NULL DEFAULT true;
-- When the printer confirmed the ticket (NULL: not confirmed, or delivered by a hub from before handshakes).
ALTER TABLE print_jobs ADD COLUMN IF NOT EXISTS acknowledged_at timestamptz;
-- A ticket a person said needs nothing more.
ALTER TABLE print_jobs DROP CONSTRAINT IF EXISTS print_jobs_status_check;
ALTER TABLE print_jobs ADD CONSTRAINT print_jobs_status_check CHECK (status IN ('queued','leased','done','failed','unconfirmed','rerouted','dismissed'));

ALTER TABLE print_alerts DROP CONSTRAINT IF EXISTS print_alerts_kind_check;
ALTER TABLE print_alerts ADD CONSTRAINT print_alerts_kind_check CHECK (kind IN ('rerouted','no_backup','repeated_reroute','needs_decision'));
-- "Ignore for a short while": the till does not interrupt again until then. The alert stays in the inbox.
ALTER TABLE print_alerts ADD COLUMN IF NOT EXISTS snooze_until timestamptz;
ALTER TABLE print_alerts ADD COLUMN IF NOT EXISTS resolved_by text;
-- How it ended: printed, sent to <printer>, cleared.
ALTER TABLE print_alerts ADD COLUMN IF NOT EXISTS resolution text;
CREATE UNIQUE INDEX IF NOT EXISTS print_alerts_one_open_per_job ON print_alerts (merchant_id, job_id) WHERE resolved_at IS NULL AND kind = 'needs_decision';
