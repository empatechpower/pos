-- Kitchen screens that say they are alive, proof of when a screen received an order, what happens when a screen goes silent
-- (the cashier is asked; nothing is sent elsewhere by itself), and an instruction an owner can send a device (reload, reinstall).

-- A kitchen screen checks in every few seconds while it is showing orders; which station it shows goes with it.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS kds_beat_at timestamptz;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS kds_station text;
-- An instruction waiting for the device: 'reload' or 'reinstall'. Taken the next time the device checks in with nothing to interrupt.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS command text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS command_at timestamptz;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS command_by text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS command_seen_at timestamptz;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS command_done_at timestamptz;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS command_last text;
-- Any device checking in (not only kitchen screens), so "last seen" stays true for a screen that only shows.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS beat_at timestamptz;

-- Orders the kitchen still has something to make for. Kept by the server as orders change, so it can tell a silent screen that matters
-- (orders waiting) from one switched off after closing.
CREATE TABLE IF NOT EXISTS kds_pending (
  merchant_id text NOT NULL,
  order_id    text NOT NULL,
  outlet_id   text,
  label       text,
  -- The order's own time for this round (the till's clock): what a screen quotes back when it says it has the order.
  sent_ms     bigint NOT NULL,
  -- When the server learnt of this round (the server's clock): delays are measured from here.
  noted_at    timestamptz NOT NULL DEFAULT now(),
  categories  text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (merchant_id, order_id)
);

-- When each kitchen screen first had each order on screen. sent_ms is the time the order (or a later course) went to the kitchen.
CREATE TABLE IF NOT EXISTS kds_receipts (
  merchant_id text NOT NULL,
  order_id    text NOT NULL,
  device_id   uuid NOT NULL,
  sent_ms     bigint NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  -- Milliseconds from the server learning of the order to this screen having it; NULL when the order was already finished.
  delay_ms    integer,
  PRIMARY KEY (merchant_id, order_id, device_id, sent_ms)
);

-- A kitchen screen that stopped checking in while orders were waiting. Every one is kept.
CREATE TABLE IF NOT EXISTS kds_incidents (
  id           bigserial PRIMARY KEY,
  merchant_id  text NOT NULL,
  outlet_id    text,
  device_id    uuid NOT NULL,
  device_name  text NOT NULL,
  station      text,
  silent_since timestamptz NOT NULL,
  opened_at    timestamptz NOT NULL DEFAULT now(),
  waiting      integer NOT NULL DEFAULT 0,
  retries      integer NOT NULL DEFAULT 0,
  -- open: the cashier is being asked. recovered: the screen came back. diverted: the cashier sent its orders elsewhere.
  status       text NOT NULL DEFAULT 'open',
  resolved_at  timestamptz,
  resolved_by  text,
  target_kind  text,
  target_id    text,
  target_name  text,
  permanent    boolean
);
CREATE INDEX IF NOT EXISTS kds_incidents_recent ON kds_incidents (merchant_id, opened_at DESC);

-- Where a silent screen's orders go instead, chosen by a person: a printer or another kitchen screen. until NULL = until someone stops it.
CREATE TABLE IF NOT EXISTS kds_diverts (
  merchant_id  text NOT NULL,
  device_id    uuid NOT NULL,
  device_name  text NOT NULL,
  outlet_id    text,
  station      text,
  target_kind  text NOT NULL,
  target_id    text NOT NULL,
  target_name  text NOT NULL,
  until        timestamptz,
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  incident_id  bigint,
  -- The screen checked in again while its orders were still going elsewhere.
  screen_back_at timestamptz,
  PRIMARY KEY (merchant_id, device_id)
);
