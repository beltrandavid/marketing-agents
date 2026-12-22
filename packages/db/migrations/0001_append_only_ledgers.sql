-- Make the ledgers insert-only in the database itself, not only in application code.
-- Triggers on new, empty tables: no rewrite, brief lock. Fix forward with a new migration.
-- A correction is a new row that supersedes an earlier one; there is no UPDATE, DELETE, or TRUNCATE path.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
SET LOCAL statement_timeout = '30s';--> statement-breakpoint
CREATE FUNCTION reject_ledger_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER consent_records_append_only BEFORE UPDATE OR DELETE ON consent_records FOR EACH ROW EXECUTE FUNCTION reject_ledger_change();--> statement-breakpoint
CREATE TRIGGER consent_records_no_truncate BEFORE TRUNCATE ON consent_records FOR EACH STATEMENT EXECUTE FUNCTION reject_ledger_change();--> statement-breakpoint
CREATE TRIGGER suppressions_append_only BEFORE UPDATE OR DELETE ON suppressions FOR EACH ROW EXECUTE FUNCTION reject_ledger_change();--> statement-breakpoint
CREATE TRIGGER suppressions_no_truncate BEFORE TRUNCATE ON suppressions FOR EACH STATEMENT EXECUTE FUNCTION reject_ledger_change();--> statement-breakpoint
CREATE TRIGGER events_append_only BEFORE UPDATE OR DELETE ON events FOR EACH ROW EXECUTE FUNCTION reject_ledger_change();--> statement-breakpoint
CREATE TRIGGER events_no_truncate BEFORE TRUNCATE ON events FOR EACH STATEMENT EXECUTE FUNCTION reject_ledger_change();--> statement-breakpoint
CREATE TRIGGER cost_entries_append_only BEFORE UPDATE OR DELETE ON cost_entries FOR EACH ROW EXECUTE FUNCTION reject_ledger_change();--> statement-breakpoint
CREATE TRIGGER cost_entries_no_truncate BEFORE TRUNCATE ON cost_entries FOR EACH STATEMENT EXECUTE FUNCTION reject_ledger_change();--> statement-breakpoint
CREATE TRIGGER field_provenance_append_only BEFORE UPDATE OR DELETE ON field_provenance FOR EACH ROW EXECUTE FUNCTION reject_ledger_change();--> statement-breakpoint
CREATE TRIGGER field_provenance_no_truncate BEFORE TRUNCATE ON field_provenance FOR EACH STATEMENT EXECUTE FUNCTION reject_ledger_change();
