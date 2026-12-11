-- Take-away packaging (TengSern's addendum of 11 Dec 2026): the container an item is packed in, how many go with one of it, and the mark
-- on a container product itself (managed by the system: never on the selling screen, never sold as a line of its own).
ALTER TABLE products ADD COLUMN IF NOT EXISTS packaging_product_id text;
ALTER TABLE products ADD COLUMN IF NOT EXISTS containers_per_unit integer NOT NULL DEFAULT 1;
ALTER TABLE products ADD COLUMN IF NOT EXISTS system_managed boolean NOT NULL DEFAULT false;

-- A category's default container: it is put on every item already in the category, and on each item added to it later.
-- The link on the item itself is the truth: changing one item never changes the default.
CREATE TABLE IF NOT EXISTS category_packaging (
  merchant_id          text NOT NULL,
  category             text NOT NULL,
  packaging_product_id text NOT NULL,
  containers_per_unit  integer NOT NULL DEFAULT 1,
  PRIMARY KEY (merchant_id, category)
);
