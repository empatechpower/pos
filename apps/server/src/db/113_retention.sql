-- Retention (owner, 8 Dec 2026).
-- (a) Audit records are never deleted: the database itself refuses it, so no code path can do it by mistake. The last five years stay
--     in this table; moving older rows to an archive is a copy-out done under the owner's control, not a delete by the application.
CREATE OR REPLACE FUNCTION audit_log_keep() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit records are never deleted or changed';
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS audit_log_no_delete ON audit_log;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE OR UPDATE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_keep();

-- (b) Documents are reviewed once a month, per merchant: anything older than the merchant's period (six months unless it is on a
--     higher storage tier) is deleted at the review. One row per merchant and month, so a review never runs twice.
CREATE TABLE IF NOT EXISTS retention_reviews (
  merchant_id text NOT NULL,
  month       text NOT NULL,              -- 'YYYY-MM' of the review
  keep_months int  NOT NULL,
  cutoff      timestamptz NOT NULL,
  deleted     jsonb NOT NULL DEFAULT '{}'::jsonb,
  ran_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, month)
);
