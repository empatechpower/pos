-- An optional second level inside a category (Category -> Subcategory -> Item). Blank = the item sits directly in its category.
ALTER TABLE products ADD COLUMN IF NOT EXISTS subcategory text;
