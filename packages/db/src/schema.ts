import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Application schema. Rules from the Database Guide:
 * - every tenant-owned table has a non-null tenant_id, and business-record unique keys include it;
 * - child rows reference parents through (tenant_id, id), so a row cannot point into another tenant;
 * - consent_records, suppressions, events, cost_entries, and field_provenance are insert-only
 *   (enforced by triggers in migration 0001).
 */

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const tenantId = () => uuid("tenant_id").notNull();

export const tenants = pgTable("tenants", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  status: text("status", { enum: ["active", "paused"] }).notNull().default("active"),
  killSwitch: boolean("kill_switch").notNull().default(false),
  monthlyCostCapUsd: numeric("monthly_cost_cap_usd", { precision: 12, scale: 4 }),
  createdBy: text("created_by").notNull(),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  version: integer("version").notNull().default(1),
});

/**
 * Operator sign-in tables, in the shape Better Auth's Drizzle adapter expects (user, session,
 * account, verification). Operators are agency staff, not tenant records, so these carry no tenant_id.
 * Sign-up is disabled; accounts are created by an admin (see apps/web/scripts/create-operator.ts).
 */
export const authUsers = pgTable(
  "auth_users",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    role: text("role", { enum: ["operator", "admin"] }).notNull().default("operator"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("auth_users_email_key").on(sql`lower(${t.email})`)],
);

export const authSessions = pgTable(
  "auth_sessions",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    userId: text("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("auth_sessions_user_idx").on(t.userId)],
);

export const authAccounts = pgTable(
  "auth_accounts",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => authUsers.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("auth_accounts_user_idx").on(t.userId)],
);

export const authVerifications = pgTable("auth_verifications", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Better Auth's sign-in attempt counters, in the database so every console instance shares them. */
export const authRateLimits = pgTable("auth_rate_limits", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

/** One row per contract identity, so other tables can reference a contract by tenant, id, and kind. */
export const contracts = pgTable(
  "contracts",
  {
    tenantId: tenantId().references(() => tenants.id),
    contractId: uuid("contract_id").notNull(),
    kind: text("kind", { enum: ["business_profile", "brand_voice", "audience_spec", "offer", "campaign"] }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.contractId] }),
    unique("contracts_tenant_id_kind_key").on(t.tenantId, t.contractId, t.kind),
  ],
);

export const contractVersions = pgTable(
  "contract_versions",
  {
    tenantId: tenantId().references(() => tenants.id),
    contractId: uuid("contract_id").notNull(),
    kind: text("kind", { enum: ["business_profile", "brand_voice", "audience_spec", "offer", "campaign"] }).notNull(),
    version: integer("version").notNull(),
    schemaVersion: integer("schema_version").notNull(),
    data: jsonb("data").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    approvedBy: text("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.contractId, t.version] }),
    foreignKey({
      name: "contract_versions_contract_fk",
      columns: [t.tenantId, t.contractId, t.kind],
      foreignColumns: [contracts.tenantId, contracts.contractId, contracts.kind],
    }),
    index("contract_versions_kind_idx").on(t.tenantId, t.kind),
    check("contract_versions_version_positive", sql`${t.version} > 0`),
    check("contract_versions_approval_pair", sql`(${t.approvedBy} IS NULL) = (${t.approvedAt} IS NULL)`),
  ],
);

export const organizations = pgTable(
  "organizations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId().references(() => tenants.id),
    name: text("name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    normalizedDomain: text("normalized_domain"),
    registryId: text("registry_id"),
    placeId: text("place_id"),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    unique("organizations_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("organizations_domain_key").on(t.tenantId, t.normalizedDomain).where(sql`${t.normalizedDomain} IS NOT NULL`),
    uniqueIndex("organizations_registry_key").on(t.tenantId, t.registryId).where(sql`${t.registryId} IS NOT NULL`),
    uniqueIndex("organizations_place_key").on(t.tenantId, t.placeId).where(sql`${t.placeId} IS NOT NULL`),
    index("organizations_name_idx").on(t.tenantId, t.normalizedName),
  ],
);

export const people = pgTable(
  "people",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId().references(() => tenants.id),
    organizationId: uuid("organization_id"),
    fullName: text("full_name").notNull(),
    roleTitle: text("role_title"),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    unique("people_tenant_id_key").on(t.tenantId, t.id),
    foreignKey({ name: "people_organization_id_fk", columns: [t.tenantId, t.organizationId], foreignColumns: [organizations.tenantId, organizations.id] }),
  ],
);

export const contactPoints = pgTable(
  "contact_points",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId().references(() => tenants.id),
    organizationId: uuid("organization_id"),
    personId: uuid("person_id"),
    channel: text("channel", { enum: ["email", "phone", "postal", "social", "form"] }).notNull(),
    value: text("value").notNull(),
    normalizedValue: text("normalized_value").notNull(),
    /** How the route was obtained, such as `published_on_business_site` or `inbound_form`. */
    obtainedVia: text("obtained_via").notNull(),
    permittedUses: text("permitted_uses").array().notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    unique("contact_points_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("contact_points_value_key").on(t.tenantId, t.channel, t.normalizedValue),
    foreignKey({ name: "contact_points_organization_id_fk", columns: [t.tenantId, t.organizationId], foreignColumns: [organizations.tenantId, organizations.id] }),
    foreignKey({ name: "contact_points_person_id_fk", columns: [t.tenantId, t.personId], foreignColumns: [people.tenantId, people.id] }),
    check("contact_points_owner", sql`${t.organizationId} IS NOT NULL OR ${t.personId} IS NOT NULL`),
    check("contact_points_uses", sql`${t.permittedUses} <@ ARRAY['marketing','service']::text[]`),
  ],
);

export const leads = pgTable(
  "leads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId().references(() => tenants.id),
    organizationId: uuid("organization_id"),
    personId: uuid("person_id"),
    audienceSpecId: uuid("audience_spec_id").notNull(),
    /** Always `audience_spec`; lets the foreign key below require that the lead's audience is an audience spec. */
    audienceSpecKind: text("audience_spec_kind")
      .notNull()
      .generatedAlwaysAs(sql`'audience_spec'`),
    stage: text("stage").notNull().default("new"),
    score: numeric("score", { precision: 6, scale: 3 }),
    scorerVersion: text("scorer_version"),
    scoreBreakdown: jsonb("score_breakdown"),
    nextAction: text("next_action"),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    unique("leads_tenant_id_key").on(t.tenantId, t.id),
    foreignKey({ name: "leads_organization_id_fk", columns: [t.tenantId, t.organizationId], foreignColumns: [organizations.tenantId, organizations.id] }),
    foreignKey({ name: "leads_person_id_fk", columns: [t.tenantId, t.personId], foreignColumns: [people.tenantId, people.id] }),
    foreignKey({
      name: "leads_audience_spec_fk",
      columns: [t.tenantId, t.audienceSpecId, t.audienceSpecKind],
      foreignColumns: [contracts.tenantId, contracts.contractId, contracts.kind],
    }),
    check("leads_subject", sql`${t.organizationId} IS NOT NULL OR ${t.personId} IS NOT NULL`),
    check("leads_score_has_version", sql`${t.score} IS NULL OR ${t.scorerVersion} IS NOT NULL`),
  ],
);

export const fieldProvenance = pgTable(
  "field_provenance",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId().references(() => tenants.id),
    entityType: text("entity_type", { enum: ["organization", "person", "contact_point", "lead"] }).notNull(),
    entityId: uuid("entity_id").notNull(),
    field: text("field").notNull(),
    value: jsonb("value"),
    origin: text("origin", { enum: ["external", "model", "operator"] }).notNull(),
    sourceUrl: text("source_url"),
    retrievedAt: timestamp("retrieved_at", { withTimezone: true }),
    snapshotHash: text("snapshot_hash"),
    sources: jsonb("sources"),
    confidence: numeric("confidence", { precision: 4, scale: 3 }),
    extractorVersion: text("extractor_version"),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("field_provenance_entity_idx").on(t.tenantId, t.entityType, t.entityId),
    check(
      "field_provenance_external",
      sql`${t.origin} <> 'external' OR (${t.sourceUrl} IS NOT NULL AND ${t.retrievedAt} IS NOT NULL AND ${t.snapshotHash} IS NOT NULL)`,
    ),
    check(
      "field_provenance_model",
      sql`${t.origin} <> 'model' OR (${t.sources} IS NOT NULL AND ${t.confidence} IS NOT NULL AND ${t.extractorVersion} IS NOT NULL)`,
    ),
  ],
);

export const entityReviewItems = pgTable(
  "entity_review_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId().references(() => tenants.id),
    entityType: text("entity_type", { enum: ["organization"] }).notNull(),
    reason: text("reason").notNull(),
    candidate: jsonb("candidate").notNull(),
    matchedIds: uuid("matched_ids").array().notNull(),
    status: text("status", { enum: ["open", "merged", "created", "rejected"] }).notNull().default("open"),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    resolvedBy: text("resolved_by"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [index("entity_review_items_open_idx").on(t.tenantId, t.status)],
);

export const consentRecords = pgTable(
  "consent_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId().references(() => tenants.id),
    contactPointId: uuid("contact_point_id").notNull(),
    /** Insertion order, the final tie-break when two records share effective and recorded times. */
    sequence: bigint("sequence", { mode: "number" }).notNull().generatedAlwaysAsIdentity(),
    action: text("action", { enum: ["grant", "revoke"] }).notNull(),
    basis: text("basis"),
    purpose: text("purpose", { enum: ["marketing", "service"] }).notNull(),
    channel: text("channel").notNull(),
    jurisdiction: text("jurisdiction").notNull(),
    evidence: jsonb("evidence").notNull(),
    effectiveAt: timestamp("effective_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    recordedBy: text("recorded_by").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("consent_records_contact_idx").on(t.tenantId, t.contactPointId),
    foreignKey({ name: "consent_records_contact_point_id_fk", columns: [t.tenantId, t.contactPointId], foreignColumns: [contactPoints.tenantId, contactPoints.id] }),
    check("consent_records_basis", sql`(${t.action} = 'grant') = (${t.basis} IS NOT NULL)`),
  ],
);

export const suppressions = pgTable(
  "suppressions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId().references(() => tenants.id),
    contactPointId: uuid("contact_point_id").notNull(),
    channel: text("channel").notNull(),
    reason: text("reason", { enum: ["opt_out", "bounce", "complaint", "existing_customer", "operator"] }).notNull(),
    evidence: jsonb("evidence").notNull(),
    effectiveAt: timestamp("effective_at", { withTimezone: true }).notNull(),
    recordedBy: text("recorded_by").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("suppressions_contact_idx").on(t.tenantId, t.contactPointId),
    foreignKey({ name: "suppressions_contact_point_id_fk", columns: [t.tenantId, t.contactPointId], foreignColumns: [contactPoints.tenantId, contactPoints.id] }),
  ],
);

export const runs = pgTable(
  "runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId().references(() => tenants.id),
    kind: text("kind").notNull(),
    agent: text("agent").notNull(),
    status: text("status", { enum: ["running", "completed", "capped", "halted", "failed"] }).notNull().default("running"),
    costCapUsd: numeric("cost_cap_usd", { precision: 12, scale: 4 }).notNull(),
    workflowId: text("workflow_id"),
    partialResults: jsonb("partial_results").notNull().default([]),
    stopReason: text("stop_reason"),
    createdBy: text("created_by").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    unique("runs_tenant_id_key").on(t.tenantId, t.id),
    index("runs_recent_idx").on(t.tenantId, t.startedAt),
    check("runs_cap_nonnegative", sql`${t.costCapUsd} >= 0`),
  ],
);

export const events = pgTable(
  "events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId().references(() => tenants.id),
    type: text("type").notNull(),
    actorKind: text("actor_kind", { enum: ["operator", "agent", "service", "system"] }).notNull(),
    actorId: text("actor_id").notNull(),
    actorVersion: text("actor_version"),
    subjectType: text("subject_type"),
    subjectId: text("subject_id"),
    campaignId: uuid("campaign_id"),
    runId: uuid("run_id"),
    payload: jsonb("payload").notNull().default({}),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("events_type_idx").on(t.tenantId, t.type, t.recordedAt),
    index("events_run_idx").on(t.tenantId, t.runId),
    foreignKey({ name: "events_run_id_fk", columns: [t.tenantId, t.runId], foreignColumns: [runs.tenantId, runs.id] }),
    // A campaign link names a contract of the event's own tenant; recordEvent also checks its kind.
    foreignKey({
      name: "events_campaign_id_fk",
      columns: [t.tenantId, t.campaignId],
      foreignColumns: [contracts.tenantId, contracts.contractId],
    }),
    check("events_type_shape", sql`${t.type} ~ '^[a-z][a-z_]*\\.[a-z][a-z_]*$'`),
  ],
);

export const costEntries = pgTable(
  "cost_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId().references(() => tenants.id),
    runId: uuid("run_id"),
    agent: text("agent").notNull(),
    category: text("category", { enum: ["model", "data_vendor", "send"] }).notNull(),
    /** A reservation is written before a billable call; an adjustment settles it to the actual cost. */
    entryType: text("entry_type", { enum: ["reservation", "adjustment"] }).notNull(),
    amountUsd: numeric("amount_usd", { precision: 12, scale: 4 }).notNull(),
    reservationId: uuid("reservation_id"),
    idempotencyKey: text("idempotency_key").notNull(),
    description: text("description").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("cost_entries_idempotency_key").on(t.tenantId, t.idempotencyKey),
    index("cost_entries_run_idx").on(t.tenantId, t.runId),
    index("cost_entries_month_idx").on(t.tenantId, t.recordedAt),
    // The platform-wide data-vendor sum runs under a global lock, so it must not scan other categories.
    index("cost_entries_vendor_month_idx").on(t.recordedAt).where(sql`${t.category} = 'data_vendor'`),
    uniqueIndex("cost_entries_one_settlement").on(t.tenantId, t.reservationId).where(sql`${t.entryType} = 'adjustment'`),
    unique("cost_entries_tenant_id_id_key").on(t.tenantId, t.id),
    // An adjustment settles a reservation of its own tenant.
    foreignKey({
      name: "cost_entries_reservation_id_fk",
      columns: [t.tenantId, t.reservationId],
      foreignColumns: [t.tenantId, t.id],
    }),
    foreignKey({ name: "cost_entries_run_id_fk", columns: [t.tenantId, t.runId], foreignColumns: [runs.tenantId, runs.id] }),
    check("cost_entries_reservation_positive", sql`${t.entryType} <> 'reservation' OR ${t.amountUsd} >= 0`),
    check("cost_entries_adjustment_link", sql`${t.entryType} <> 'adjustment' OR ${t.reservationId} IS NOT NULL`),
  ],
);
