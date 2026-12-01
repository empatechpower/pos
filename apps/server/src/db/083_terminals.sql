-- Payment terminals a till is paired with (TengSern, 1 Dec 2026: "this should work like any payment terminal we are going to
-- connect"). The first kind is the Rezein Soundbox (Virtual Soundbox handbook v1.0): a spare phone or tablet that shows a PayNow QR
-- and says the amount aloud when the money arrives. A card terminal later is another kind on the same pairing.

-- A device that is a terminal says what kind it is, and checks in while its app is open.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS terminal_kind text;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS terminal_poll_at timestamptz;

-- Which till a terminal is paired with. One active pairing per terminal for now; the table does not limit a till to one terminal.
CREATE TABLE IF NOT EXISTS terminal_pairings (
  id                 bigserial PRIMARY KEY,
  merchant_id        text NOT NULL,
  outlet_id          text NOT NULL,
  kind               text NOT NULL DEFAULT 'soundbox',
  terminal_device_id uuid NOT NULL,
  pos_device_id      uuid NOT NULL,
  state              text NOT NULL DEFAULT 'ACTIVE',
  paired_at          timestamptz NOT NULL DEFAULT now(),
  paired_by          text,
  ended_at           timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS terminal_pairings_one_active ON terminal_pairings (merchant_id, terminal_device_id) WHERE state = 'ACTIVE';

-- A terminal asking to be paired shows a six-digit code for ten minutes; a till types it in. The code works once.
CREATE TABLE IF NOT EXISTS terminal_pairing_sessions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id      text NOT NULL,
  kind             text NOT NULL DEFAULT 'soundbox',
  code_hash        text NOT NULL,
  secret_hash      text NOT NULL,
  -- The device asking, when it is already one of the shop's devices; NULL for a new one, which the pairing then creates.
  device_id        uuid,
  result_device_id uuid,
  expires_at       timestamptz NOT NULL,
  used_at          timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS terminal_pairing_sessions_code ON terminal_pairing_sessions (merchant_id, code_hash) WHERE used_at IS NULL;

-- A payment shown on a terminal: which device shows it (and announces it), and whether the till pushed it or the terminal keyed it.
ALTER TABLE payment_expectations ADD COLUMN IF NOT EXISTS device_id uuid;
ALTER TABLE payment_expectations ADD COLUMN IF NOT EXISTS source text;
-- Who ended it before it was paid: TERMINAL, POS, or SUPERSEDED (a newer QR took the screen). NULL when it simply ran out of time.
ALTER TABLE payment_expectations ADD COLUMN IF NOT EXISTS cancelled_by text;
CREATE INDEX IF NOT EXISTS payment_expectations_device ON payment_expectations (merchant_id, device_id, issued_at DESC) WHERE device_id IS NOT NULL;

-- What a terminal says it did with a payment (shown, announced): for answering a support call, never a claim that money arrived.
CREATE TABLE IF NOT EXISTS terminal_acks (
  merchant_id text NOT NULL,
  payment_id  text NOT NULL,
  device_id   uuid NOT NULL,
  event       text NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, payment_id, device_id, event)
);
