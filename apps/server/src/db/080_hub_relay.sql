-- The shop's hub passes orders between the shop's own devices when the internet is down (developer package B-3). Each outlet has one
-- key that its devices and its hub share; the hub tells the server where it can be reached on the shop's network.
CREATE TABLE IF NOT EXISTS hub_relays (
  merchant_id text NOT NULL,
  outlet_id   text NOT NULL,
  relay_key   text NOT NULL,
  lan_url     text,
  device_id   uuid,
  seen_at     timestamptz,
  PRIMARY KEY (merchant_id, outlet_id)
);
