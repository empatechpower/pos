-- Sold by weight: the item's price is per kilogram and each sale is weighed (core weight.ts). Re-runnable: this file runs on every start.
ALTER TABLE products ADD COLUMN IF NOT EXISTS by_weight boolean NOT NULL DEFAULT false;
