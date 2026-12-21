-- A barcode (or SKU) on an item, so the till can add it by scanning or typing the code.
-- (It used to be "one code belongs to one item", kept by a unique index made here. Since 127_more_barcodes.sql the same code may be on
-- several items, so this file no longer makes that index: every file here runs on every start, and it would come back.)
ALTER TABLE products ADD COLUMN IF NOT EXISTS barcode text;
