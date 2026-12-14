-- Rows an item import could not take (Kickoff C3.19, LOCKED): kept in full, as the file had them (every column under its own heading,
-- the source's own ids included), with why. They are not products and can never be sold; someone who manages the menu deals with each
-- one (adds the item by hand, fixes the file and imports again) and then marks it done. Nothing is silently dropped.
CREATE TABLE IF NOT EXISTS import_exceptions (
  merchant_id text NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  file_name   text NOT NULL DEFAULT '',
  row_no      integer NOT NULL,
  reason      text NOT NULL,
  raw         jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  text,
  cleared_at  timestamptz,
  cleared_by  text,
  PRIMARY KEY (merchant_id, id)
);
CREATE INDEX IF NOT EXISTS import_exceptions_open ON import_exceptions (merchant_id, created_at) WHERE cleared_at IS NULL;
