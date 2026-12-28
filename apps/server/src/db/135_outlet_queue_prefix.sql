-- TengSern, 28 Dec 2026: "Prefix is not needed, make it an option to have prefix, default just 3 digit queue number, recycle when hit 999."
-- Off (the default): one 3-digit number for the outlet, 001 to 999 and round again, given by the server. On: each till puts its own letter
-- in front of its own count (A001), which is what lets several tills number orders with no internet and never clash.
ALTER TABLE outlets ADD COLUMN IF NOT EXISTS queue_prefix boolean NOT NULL DEFAULT false;
