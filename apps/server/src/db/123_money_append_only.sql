-- Money and stock history is only ever added to (kickoff spec D0.5): a correction is a new row that names what it reverses. The database
-- itself refuses to change or delete these rows, so no code path can do it by mistake.
CREATE OR REPLACE FUNCTION history_keep() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% rows are never changed or deleted: add a correcting row', TG_TABLE_NAME;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS events_append_only ON events;
CREATE TRIGGER events_append_only BEFORE UPDATE OR DELETE ON events FOR EACH ROW EXECUTE FUNCTION history_keep();
DROP TRIGGER IF EXISTS ledger_entries_append_only ON ledger_entries;
CREATE TRIGGER ledger_entries_append_only BEFORE UPDATE OR DELETE ON ledger_entries FOR EACH ROW EXECUTE FUNCTION history_keep();
DROP TRIGGER IF EXISTS points_entries_append_only ON points_entries;
CREATE TRIGGER points_entries_append_only BEFORE UPDATE OR DELETE ON points_entries FOR EACH ROW EXECUTE FUNCTION history_keep();
DROP TRIGGER IF EXISTS gift_card_entries_append_only ON gift_card_entries;
CREATE TRIGGER gift_card_entries_append_only BEFORE UPDATE OR DELETE ON gift_card_entries FOR EACH ROW EXECUTE FUNCTION history_keep();
DROP TRIGGER IF EXISTS stock_movements_append_only ON stock_movements;
CREATE TRIGGER stock_movements_append_only BEFORE UPDATE OR DELETE ON stock_movements FOR EACH ROW EXECUTE FUNCTION history_keep();
