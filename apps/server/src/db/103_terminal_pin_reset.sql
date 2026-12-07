-- When a manager last reset this Soundbox's settings PIN from the back office. The device forgets its PIN when it sees a newer time.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS terminal_pin_reset_at timestamptz;
