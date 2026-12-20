-- Tenant-scoped run links on events, and cost-ledger indexes.
-- - events_run_id_fk: an event can only name a run of its own tenant.
-- - cost_entries_vendor_month_idx: keeps the platform data-vendor sum (run under a global lock) off other rows.
-- - cost_entries_one_settlement: at most one adjustment per reservation.
-- Small tables before first deployment; brief locks. Fix forward with a new migration.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
SET LOCAL statement_timeout = '30s';--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_run_id_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."runs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cost_entries_vendor_month_idx" ON "cost_entries" USING btree ("recorded_at") WHERE "cost_entries"."category" = 'data_vendor';--> statement-breakpoint
CREATE UNIQUE INDEX "cost_entries_one_settlement" ON "cost_entries" USING btree ("tenant_id","reservation_id") WHERE "cost_entries"."entry_type" = 'adjustment';
