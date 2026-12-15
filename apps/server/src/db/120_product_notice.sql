-- A notice-only item (TengSern, 15 Dec 2026: Pet Grooming "Rabbit" in the W-Template): it shows on the till, and tapping it shows this
-- text and stops. It is never sold: not on the till, not online, not at the kiosk. NULL = an ordinary item.
ALTER TABLE products ADD COLUMN IF NOT EXISTS notice text;
