-- Named roles a shop makes for itself (Supervisor, Barista...), each based on Cashier or Manager with its own permissions (the Revel
-- role x permission model, TengSern 29 Nov 2026). The roles live with the shop's permission choice (merchant_settings 'permissions');
-- a person holds one by its id here, beside their base role. Re-runnable: this file runs on every start.
ALTER TABLE staff ADD COLUMN IF NOT EXISTS role_id text;
