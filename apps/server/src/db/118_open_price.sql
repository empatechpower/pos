-- An open-price item ("Open Item" in the W-Template handover of 13 Dec 2026): it has no price of its own; the cashier types the price at
-- each sale. Till only: it is never on the online menu or the kiosk. Every entry is recorded as a price set by hand, with who typed it.
ALTER TABLE products ADD COLUMN IF NOT EXISTS open_price boolean NOT NULL DEFAULT false;
