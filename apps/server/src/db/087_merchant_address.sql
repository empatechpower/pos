-- Shop addresses by path (TengSern, 3 Dec 2026): rezein.com/<currency>/<brand>/<outlet>, e.g. rezein.com/sgd/soi19/mber. The brand
-- is the merchant's id; the currency is the merchant's own. A web address of its own (soi19.rezein.com) is now optional: a merchant
-- can be reached by path alone. Re-runnable: this file runs on every start.
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'sgd';
ALTER TABLE merchants ALTER COLUMN host DROP NOT NULL;
