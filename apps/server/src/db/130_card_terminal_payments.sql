-- Payments sent to a card terminal (cardTerminals.ts; the first provider is YeahPay's Cloud MISPOS). The server asks the provider to
-- start the payment on the terminal and learns how it ended from the provider's answer, or by asking again. An order is marked paid
-- only from a row here that reached PAID.
CREATE TABLE IF NOT EXISTS card_terminal_payments (
  merchant_id       text NOT NULL,
  payment_id        text NOT NULL,                 -- our own number for it at the provider (letters and digits, 16 to 64)
  provider          text NOT NULL DEFAULT 'yeahpay',
  order_id          text NOT NULL,
  outlet_id         text,
  terminal_id       text NOT NULL,                 -- the terminal in this shop's setup
  device_sn         text NOT NULL,                 -- its serial number at the time, kept even if the setup changes
  method            text NOT NULL,                 -- card, wechat, alipay, grabpay, dash, paynow, thaiqr
  amount_cents      integer NOT NULL,
  -- WAITING: sent, the customer is at the terminal. CHECKING: no clear answer, the server is asking. PAID / FAILED: final.
  -- UNKNOWN: still no clear answer after a long time; staff are told and the server keeps asking, slowly.
  state             text NOT NULL DEFAULT 'WAITING' CHECK (state IN ('WAITING','CHECKING','PAID','FAILED','UNKNOWN')),
  message           text,
  provider_order_id text,                          -- the provider's own number, once it is paid
  pay_way           text,                          -- what was used, as the provider names it (VISA, MASTER, GrabPay...)
  applied           boolean NOT NULL DEFAULT false, -- the payment is on the order
  cancel_asked_at   timestamptz,
  pos_device_id     uuid,
  staff_id          text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  next_check_at     timestamptz,
  -- Giving it back (a void or a refund through the terminal's provider): our number for it, which refund on the order asked, and how it went.
  refund_biz_id     text,
  refund_id         text,
  refund_state      text CHECK (refund_state IN ('PENDING','DONE','FAILED')),
  refund_at         timestamptz,
  PRIMARY KEY (merchant_id, payment_id)
);
CREATE INDEX IF NOT EXISTS card_terminal_payments_open ON card_terminal_payments (merchant_id, next_check_at) WHERE state IN ('WAITING','CHECKING','UNKNOWN') OR refund_state = 'PENDING';
CREATE INDEX IF NOT EXISTS card_terminal_payments_order ON card_terminal_payments (merchant_id, order_id);
CREATE INDEX IF NOT EXISTS card_terminal_payments_provider ON card_terminal_payments (merchant_id, provider_order_id) WHERE provider_order_id IS NOT NULL;
-- A payment may be for one check of a split bill (the boss, 23 Dec 2026: each check goes to the terminal as an order of its own).
ALTER TABLE card_terminal_payments ADD COLUMN IF NOT EXISTS check_id text;
