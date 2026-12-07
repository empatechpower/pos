-- Finding printers by itself (Q&A C-1): a manager asks, the outlet's hub looks around the shop's network and at what is plugged into it
-- or paired with it, and reports what it found. One row per outlet: the latest asking and the latest answer.
CREATE TABLE IF NOT EXISTS printer_finds (
  merchant_id text NOT NULL,
  outlet_id text NOT NULL,
  asked_at timestamptz,
  found_at timestamptz,
  device_id text,
  found jsonb NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (merchant_id, outlet_id)
);

-- Star-compatible printers (Q&A C-1): one more language a receipt or kitchen printer may speak.
ALTER TABLE printers DROP CONSTRAINT IF EXISTS printers_language_check;
ALTER TABLE printers ADD CONSTRAINT printers_language_check CHECK (language IN ('escpos','star','zpl','epl'));
