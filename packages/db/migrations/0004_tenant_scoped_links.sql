-- Tenant-scoped links for settlements and campaign events.
-- - cost_entries_tenant_id_id_key + cost_entries_reservation_id_fk: an adjustment settles a reservation of its own tenant.
-- - events_campaign_id_fk: an event can only name a contract of its own tenant as its campaign.
-- Small tables before first deployment; brief locks. Fix forward with a new migration.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
SET LOCAL statement_timeout = '30s';--> statement-breakpoint
ALTER TABLE "cost_entries" ADD CONSTRAINT "cost_entries_tenant_id_id_key" UNIQUE("tenant_id","id");--> statement-breakpoint
ALTER TABLE "cost_entries" ADD CONSTRAINT "cost_entries_reservation_id_fk" FOREIGN KEY ("tenant_id","reservation_id") REFERENCES "public"."cost_entries"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_campaign_id_fk" FOREIGN KEY ("tenant_id","campaign_id") REFERENCES "public"."contracts"("tenant_id","contract_id") ON DELETE no action ON UPDATE no action;
