-- One item can carry many barcodes (the same drink from different origins has a different code on each), with no fixed number:
-- `barcode` stays the item's main code, the one a receipt prints, and `more_barcodes` holds the others.
-- The same code may also be on more than one item; the till then asks the cashier which one. So a code is no longer unique.
ALTER TABLE products ADD COLUMN IF NOT EXISTS more_barcodes text[] NOT NULL DEFAULT '{}';
DROP INDEX IF EXISTS products_barcode;
CREATE INDEX IF NOT EXISTS products_barcode_any ON products (merchant_id, barcode) WHERE barcode IS NOT NULL;
