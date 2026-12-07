-- A top-up bonus (TengSern, 17 Nov 2026: "each merchant sets a bonus % and a minimum top-up; 5%, minimum $50, top-up $100 gives $105 face
-- value"). The bonus is its own kind of ledger entry, so what a member paid (top-ups) and what they were given (bonus) stay apart: the
-- paid/face ratio can always be read from the ledger. Re-runnable: this file runs on every start.
ALTER TABLE ledger_entries DROP CONSTRAINT IF EXISTS ledger_entries_kind_check;
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_kind_check CHECK (kind IN ('topup','spend','refund','adjust','bonus'));
