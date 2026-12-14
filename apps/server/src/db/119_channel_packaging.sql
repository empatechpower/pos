-- Whether an order type gets take-away packaging is the shop's own choice for each order type (TengSern's standing rule: a policy choice
-- is a merchant setting). NULL = as before: every order type that is not dine-in.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS packaging boolean;
