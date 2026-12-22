-- Contract identities, sign-in attempt counters, and a causal order for consent records.
-- - contracts: one row per contract, backfilled from contract_versions, so leads can reference an
--   audience spec of their own tenant by (tenant_id, contract_id, kind).
-- - leads.audience_spec_kind and consent_records.sequence: added columns rewrite those tables; both
--   are empty or small before first deployment. Brief locks; fix forward with a new migration.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
SET LOCAL statement_timeout = '30s';--> statement-breakpoint
CREATE TABLE "auth_rate_limits" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"count" integer NOT NULL,
	"last_request" bigint NOT NULL,
	CONSTRAINT "auth_rate_limits_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "contracts" (
	"tenant_id" uuid NOT NULL,
	"contract_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contracts_tenant_id_contract_id_pk" PRIMARY KEY("tenant_id","contract_id"),
	CONSTRAINT "contracts_tenant_id_kind_key" UNIQUE("tenant_id","contract_id","kind")
);
--> statement-breakpoint
ALTER TABLE "consent_records" ADD COLUMN "sequence" bigint NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "consent_records_sequence_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1);--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "audience_spec_kind" text GENERATED ALWAYS AS ('audience_spec') STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
INSERT INTO "contracts" ("tenant_id", "contract_id", "kind", "created_at")
SELECT "tenant_id", "contract_id", min("kind"), min("created_at") FROM "contract_versions" GROUP BY "tenant_id", "contract_id";--> statement-breakpoint
ALTER TABLE "contract_versions" ADD CONSTRAINT "contract_versions_contract_fk" FOREIGN KEY ("tenant_id","contract_id","kind") REFERENCES "public"."contracts"("tenant_id","contract_id","kind") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_audience_spec_fk" FOREIGN KEY ("tenant_id","audience_spec_id","audience_spec_kind") REFERENCES "public"."contracts"("tenant_id","contract_id","kind") ON DELETE no action ON UPDATE no action;