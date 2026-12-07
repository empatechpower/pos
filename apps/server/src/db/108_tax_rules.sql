-- Tax that differs by price list and by dining option (TengSern, 25 Nov 2026). A merchant's own tax rates beyond its country's standard
-- one, and the rules that say where each applies. Anything left empty on a rule means "any".
CREATE TABLE IF NOT EXISTS tax_groups (
  merchant_id text NOT NULL,
  id          text NOT NULL,
  name        text NOT NULL,
  rate        numeric NOT NULL,
  PRIMARY KEY (merchant_id, id)
);
CREATE TABLE IF NOT EXISTS tax_rules (
  merchant_id  text NOT NULL,
  id           text NOT NULL,
  sort         integer NOT NULL DEFAULT 0,
  pricebook_id text,
  channel_id   text,
  product_id   text,
  category     text,
  tax_group    text NOT NULL,
  PRIMARY KEY (merchant_id, id)
);
