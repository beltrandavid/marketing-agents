-- Account maps, layered entity types, and platform-wide tool stops (WI-21, WI-23, WI-24).
-- Additive: PG-02's columns stay. people.organization_id and people.role_title are superseded by employments.
-- - New tables: employments, employment_observations, organization_relationships, scores, run_tool_failures, tool_stops.
-- - organizations gain address, point, status, entity type and attributes; people and leads gain type and attributes;
--   contact points gain deliverability and an erased marker; contracts gain a lookup key.
-- - Hand-edited from the generated SQL: the PostGIS type is unquoted, existing rows are backfilled before NOT NULL,
--   and cost_entries.tool is filled by a dropped default because that ledger rejects UPDATE.
-- - tenants without a monthly cap get $100, the new default; an admin can change it.
-- - people get their matching keys by the same rules as normalizePersonName, for Latin-script names. No people
--   are stored before the first discovery run, so the backfill is a safeguard, not a data migration.
-- Constant defaults do not rewrite tables. New CHECKs, foreign keys and indexes scan existing tables, which are
-- empty or small before first deployment. Brief locks; fix forward with a new migration.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
SET LOCAL statement_timeout = '30s';--> statement-breakpoint
CREATE TABLE "employment_observations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"employment_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"source_url" text NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"snapshot_hash" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employment_observations_key" UNIQUE("tenant_id","employment_id","kind","source_url","observed_at")
);
--> statement-breakpoint
CREATE TABLE "employments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"raw_title" text NOT NULL,
	"title_key" text NOT NULL,
	"role" text,
	"function" text NOT NULL,
	"seniority" text NOT NULL,
	"decision_role" text NOT NULL,
	"status" text NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_verified_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "employments_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "employments_role_key" UNIQUE("tenant_id","person_id","organization_id","title_key"),
	CONSTRAINT "employments_ended" CHECK (("employments"."status" = 'departed') = ("employments"."ended_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "organization_relationships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"from_organization_id" uuid NOT NULL,
	"to_organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"valid_from" timestamp with time zone,
	"valid_to" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_relationships_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "organization_relationships_distinct" CHECK ("organization_relationships"."from_organization_id" <> "organization_relationships"."to_organization_id"),
	CONSTRAINT "organization_relationships_dates" CHECK ("organization_relationships"."valid_from" IS NULL OR "organization_relationships"."valid_to" IS NULL OR "organization_relationships"."valid_to" >= "organization_relationships"."valid_from")
);
--> statement-breakpoint
CREATE TABLE "run_tool_failures" (
	"tenant_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"consecutive" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "run_tool_failures_tenant_id_run_id_tool_pk" PRIMARY KEY("tenant_id","run_id","tool")
);
--> statement-breakpoint
CREATE TABLE "scores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"scorer" text NOT NULL,
	"scorer_version" text NOT NULL,
	"value" numeric(6, 3) NOT NULL,
	"confidence" numeric(4, 3) NOT NULL,
	"breakdown" jsonb NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	CONSTRAINT "scores_confidence_range" CHECK ("scores"."confidence" BETWEEN 0 AND 1)
);
--> statement-breakpoint
CREATE TABLE "tool_stops" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tool" text NOT NULL,
	"reason" text NOT NULL,
	"opened_by_tenant_id" uuid NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cleared_by" text,
	"cleared_at" timestamp with time zone,
	CONSTRAINT "tool_stops_cleared_pair" CHECK (("tool_stops"."cleared_by" IS NULL) = ("tool_stops"."cleared_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "contact_points" DROP CONSTRAINT "contact_points_owner";--> statement-breakpoint
ALTER TABLE "tenants" ALTER COLUMN "monthly_cost_cap_usd" SET DEFAULT '100';--> statement-breakpoint
UPDATE "tenants" SET "monthly_cost_cap_usd" = 100 WHERE "monthly_cost_cap_usd" IS NULL;--> statement-breakpoint
ALTER TABLE "tenants" ALTER COLUMN "monthly_cost_cap_usd" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "contact_points" ADD COLUMN "deliverability" text DEFAULT 'unverified' NOT NULL;--> statement-breakpoint
ALTER TABLE "contact_points" ADD COLUMN "deliverability_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contact_points" ADD COLUMN "deliverability_verifier" text;--> statement-breakpoint
ALTER TABLE "contact_points" ADD COLUMN "erased_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contracts" ADD COLUMN "lookup_key" text;--> statement-breakpoint
ALTER TABLE "cost_entries" ADD COLUMN "tool" text DEFAULT 'unrecorded' NOT NULL;--> statement-breakpoint
ALTER TABLE "cost_entries" ALTER COLUMN "tool" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "entity_review_items" ADD COLUMN "resolved_entity_id" uuid;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "entity_type" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "attributes" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "address" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "location" geography(Point, 4326);--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "status" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "status_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "entity_type" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "attributes" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "normalized_name" text;--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "match_key" text;--> statement-breakpoint
UPDATE "people" SET "normalized_name" = trim(regexp_replace(regexp_replace(lower(regexp_replace(normalize("full_name", NFKD), '[\u0300-\u036f]', '', 'g')), '[''’.]', '', 'g'), '[^[:alnum:]]+', ' ', 'g'));--> statement-breakpoint
UPDATE "people" SET "match_key" = CASE WHEN position(' ' in "normalized_name") > 0 THEN left("normalized_name", 1) || ' ' || regexp_replace("normalized_name", '^.* ', '') ELSE "normalized_name" END;--> statement-breakpoint
ALTER TABLE "people" ALTER COLUMN "normalized_name" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "people" ALTER COLUMN "match_key" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "entity_type" text;--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "attributes" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "freshness_days" integer DEFAULT 90 NOT NULL;--> statement-breakpoint
ALTER TABLE "employment_observations" ADD CONSTRAINT "employment_observations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employment_observations" ADD CONSTRAINT "employment_observations_employment_id_fk" FOREIGN KEY ("tenant_id","employment_id") REFERENCES "public"."employments"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employments" ADD CONSTRAINT "employments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employments" ADD CONSTRAINT "employments_person_id_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employments" ADD CONSTRAINT "employments_organization_id_fk" FOREIGN KEY ("tenant_id","organization_id") REFERENCES "public"."organizations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_relationships" ADD CONSTRAINT "organization_relationships_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_relationships" ADD CONSTRAINT "organization_relationships_from_fk" FOREIGN KEY ("tenant_id","from_organization_id") REFERENCES "public"."organizations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_relationships" ADD CONSTRAINT "organization_relationships_to_fk" FOREIGN KEY ("tenant_id","to_organization_id") REFERENCES "public"."organizations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_tool_failures" ADD CONSTRAINT "run_tool_failures_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_tool_failures" ADD CONSTRAINT "run_tool_failures_run_id_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."runs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scores" ADD CONSTRAINT "scores_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_stops" ADD CONSTRAINT "tool_stops_opened_by_tenant_id_tenants_id_fk" FOREIGN KEY ("opened_by_tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "employment_observations_source_idx" ON "employment_observations" USING btree ("tenant_id","source_url");--> statement-breakpoint
CREATE INDEX "employments_organization_idx" ON "employments" USING btree ("tenant_id","organization_id");--> statement-breakpoint
CREATE INDEX "employments_expiry_idx" ON "employments" USING btree ("tenant_id","last_verified_at") WHERE "employments"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "organization_relationships_current_key" ON "organization_relationships" USING btree ("tenant_id","from_organization_id","to_organization_id","kind") WHERE "organization_relationships"."valid_to" IS NULL;--> statement-breakpoint
CREATE INDEX "organization_relationships_to_idx" ON "organization_relationships" USING btree ("tenant_id","to_organization_id");--> statement-breakpoint
CREATE INDEX "scores_entity_idx" ON "scores" USING btree ("tenant_id","entity_type","entity_id","scorer","computed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tool_stops_open_key" ON "tool_stops" USING btree ("tool") WHERE "tool_stops"."cleared_at" IS NULL;--> statement-breakpoint
CREATE INDEX "contact_points_person_idx" ON "contact_points" USING btree ("tenant_id","person_id");--> statement-breakpoint
CREATE INDEX "contact_points_organization_idx" ON "contact_points" USING btree ("tenant_id","organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "contracts_lookup_key" ON "contracts" USING btree ("tenant_id","kind","lookup_key") WHERE "contracts"."lookup_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "organizations_entity_type_idx" ON "organizations" USING btree ("tenant_id","entity_type");--> statement-breakpoint
CREATE INDEX "organizations_location_idx" ON "organizations" USING gist ("location");--> statement-breakpoint
CREATE INDEX "people_match_idx" ON "people" USING btree ("tenant_id","match_key");--> statement-breakpoint
ALTER TABLE "contact_points" ADD CONSTRAINT "contact_points_erased" CHECK ("contact_points"."erased_at" IS NULL OR ("contact_points"."organization_id" IS NULL AND "contact_points"."person_id" IS NULL AND "contact_points"."value" = "contact_points"."normalized_value" AND cardinality("contact_points"."permitted_uses") = 0));--> statement-breakpoint
ALTER TABLE "contact_points" ADD CONSTRAINT "contact_points_owner" CHECK ("contact_points"."organization_id" IS NOT NULL OR "contact_points"."person_id" IS NOT NULL OR "contact_points"."erased_at" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_entity_schema_lookup" CHECK (("contracts"."kind" = 'entity_schema') = ("contracts"."lookup_key" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_attributes_typed" CHECK ("leads"."entity_type" IS NOT NULL OR "leads"."attributes" = '{}'::jsonb);--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_attributes_typed" CHECK ("organizations"."entity_type" IS NOT NULL OR "organizations"."attributes" = '{}'::jsonb);--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_attributes_typed" CHECK ("people"."entity_type" IS NOT NULL OR "people"."attributes" = '{}'::jsonb);--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_freshness_positive" CHECK ("tenants"."freshness_days" > 0);