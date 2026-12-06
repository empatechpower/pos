-- Containers per item for the BCRS deposit (a 6-pack of cans = 6): the deposit is charged on each container. Re-runnable: this file runs on every start.
ALTER TABLE products ADD COLUMN IF NOT EXISTS bcrs_units smallint NOT NULL DEFAULT 1;
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_bcrs_units_check;
ALTER TABLE products ADD CONSTRAINT products_bcrs_units_check CHECK (bcrs_units BETWEEN 1 AND 99);
