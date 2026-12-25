-- The owner's decision on finding H2 of the pull request 4 adversarial review: an erased person is remembered,
-- so that the next crawl of the page they are listed on does not store them again without anyone noticing.
-- - New table erased_person_markers: keyed hashes (HMAC-SHA256) of an erased person's name, one set for each
--   organization they had a role at and one for no organization. The key is the application's
--   ERASURE_MARKER_KEY and is not in the database; the tenant and the organization are inside the hash. The
--   application writes the rows just before it calls erase_person, in the same transaction, and compares every
--   later candidate with them. erase_person itself is unchanged.
-- - Not a ledger: no append-only trigger, so a marker can be removed if that is ever needed.
-- - Still to do when the app gets its own database role (WI-04): GRANT SELECT, INSERT on this table to it.
-- One new, empty table with one index and one foreign key to tenants (a brief lock on tenants). Fix forward with a
-- new migration.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
SET LOCAL statement_timeout = '30s';--> statement-breakpoint
CREATE TABLE "erased_person_markers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name_hash" text NOT NULL,
	"form" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "erased_person_markers_form" CHECK ("erased_person_markers"."form" IN ('name', 'short')),
	CONSTRAINT "erased_person_markers_hash" CHECK ("erased_person_markers"."name_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "erased_person_markers" ADD CONSTRAINT "erased_person_markers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "erased_person_markers_key" ON "erased_person_markers" USING btree ("tenant_id","name_hash","form");
