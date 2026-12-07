-- What an option costs on one price list, when that differs from the option's own price (14 Nov handout 1.6: variant prices, modifier
-- prices and combo upcharges are resolved through the price list, the same way as the item's price). No row = the option's own price.
CREATE TABLE IF NOT EXISTS pricebook_option_prices (
  merchant_id  text NOT NULL,
  pricebook_id text NOT NULL,
  product_id   text NOT NULL,
  group_id     text NOT NULL,
  choice_id    text NOT NULL,
  price_cents  integer NOT NULL,
  PRIMARY KEY (merchant_id, pricebook_id, product_id, group_id, choice_id)
);
