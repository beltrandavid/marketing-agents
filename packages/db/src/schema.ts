import {
  contractKinds,
  decisionRoles,
  deliverabilityStatuses,
  employmentStatuses,
  jobFunctions,
  organizationStatuses,
  roleObservationKinds,
  seniorities,
} from "@marketing-agents/core";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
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

export interface GeoPoint {
  lat: number;
  lng: number;
}

/** PostGIS `geography(Point, 4326)`: distances on it are in meters. Read back from the driver's EWKB hex. */
const geographyPoint = customType<{ data: GeoPoint; driverData: string }>({
  dataType: () => "geography(Point, 4326)",
  toDriver: ({ lat, lng }) => `SRID=4326;POINT(${lng} ${lat})`,
  fromDriver: (hex) => {
    const bytes = Buffer.from(hex, "hex");
    const little = bytes[0] === 1;
    const at = (offset: number) => (little ? bytes.readDoubleLE(offset) : bytes.readDoubleBE(offset));
    // 1 byte order, 4 type, 4 SRID (always stored for geography), then longitude and latitude.
    return { lng: at(9), lat: at(17) };
  },
});

/**
 * Application schema. Rules from the Database Guide:
 * - every tenant-owned table has a non-null tenant_id, and business-record unique keys include it;
 * - child rows reference parents through (tenant_id, id), so a row cannot point into another tenant;
 * - consent_records, suppressions, events, cost_entries, and field_provenance are insert-only
 *   (enforced by triggers in migrations 0001 and 0006; erase_person is the one recorded exception).
 */

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const tenantId = () => uuid("tenant_id").notNull();

export const tenants = pgTable("tenants", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  status: text("status", { enum: ["active", "paused"] }).notNull().default("active"),
  killSwitch: boolean("kill_switch").notNull().default(false),
  /** Every tenant has a cap; the default is in dollars and an admin can change it. */
  monthlyCostCapUsd: numeric("monthly_cost_cap_usd", { precision: 12, scale: 4 }).notNull().default("100"),
  /** How many days one source observation keeps a role active (REQ-026). */
  freshnessDays: integer("freshness_days").notNull().default(90),
  createdBy: text("created_by").notNull(),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  version: integer("version").notNull().default(1),
}, (t) => [check("tenants_freshness_positive", sql`${t.freshnessDays} > 0`)]);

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
    kind: text("kind", { enum: contractKinds }).notNull(),
    /** For kinds of which a tenant has one per subject: an `entity_schema`'s entity type key. Null for other kinds. */
    lookupKey: text("lookup_key"),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.contractId] }),
    uniqueIndex("contracts_lookup_key").on(t.tenantId, t.kind, t.lookupKey).where(sql`${t.lookupKey} IS NOT NULL`),
    check("contracts_entity_schema_lookup", sql`(${t.kind} = 'entity_schema') = (${t.lookupKey} IS NOT NULL)`),
    unique("contracts_tenant_id_kind_key").on(t.tenantId, t.contractId, t.kind),
  ],
);

export const contractVersions = pgTable(
  "contract_versions",
  {
    tenantId: tenantId().references(() => tenants.id),
    contractId: uuid("contract_id").notNull(),
    kind: text("kind", { enum: contractKinds }).notNull(),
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
    address: text("address"),
    location: geographyPoint("location"),
    status: text("status", { enum: organizationStatuses }).notNull().default("unknown"),
    /** When a source last showed the status. */
    statusVerifiedAt: timestamp("status_verified_at", { withTimezone: true }),
    /** The layered entity type (REQ-028), such as `weddings.venue`; null when none is set. */
    entityType: text("entity_type"),
    /** Values of the type's fields, validated against the tenant's resolved type. */
    attributes: jsonb("attributes").$type<Record<string, unknown>>().notNull().default({}),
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
    index("organizations_entity_type_idx").on(t.tenantId, t.entityType),
    index("organizations_location_idx").using("gist", t.location),
    check("organizations_attributes_typed", sql`${t.entityType} IS NOT NULL OR ${t.attributes} = '{}'::jsonb`),
  ],
);

export const people = pgTable(
  "people",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId().references(() => tenants.id),
    /** Superseded by employments; kept until a later migration removes it. New code reads roles from employments. */
    organizationId: uuid("organization_id"),
    fullName: text("full_name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    /** First initial and last word, shared by a name and its variants (see personMatchKey). */
    matchKey: text("match_key").notNull(),
    /** Superseded by employments, as organization_id is. */
    roleTitle: text("role_title"),
    /** The layered entity type (REQ-028), such as `weddings.venue`; null when none is set. */
    entityType: text("entity_type"),
    /** Values of the type's fields, validated against the tenant's resolved type. */
    attributes: jsonb("attributes").$type<Record<string, unknown>>().notNull().default({}),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    unique("people_tenant_id_key").on(t.tenantId, t.id),
    index("people_match_idx").on(t.tenantId, t.matchKey),
    check("people_attributes_typed", sql`${t.entityType} IS NOT NULL OR ${t.attributes} = '{}'::jsonb`),
    foreignKey({ name: "people_organization_id_fk", columns: [t.tenantId, t.organizationId], foreignColumns: [organizations.tenantId, organizations.id] }),
  ],
);

/** One person's role at one organization, with the title as found and its generic meaning (REQ-025, REQ-026). */
export const employments = pgTable(
  "employments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId().references(() => tenants.id),
    personId: uuid("person_id").notNull(),
    organizationId: uuid("organization_id").notNull(),
    rawTitle: text("raw_title").notNull(),
    /** The title as a matching key, so one role found twice is one row. */
    titleKey: text("title_key").notNull(),
    /** The role's name in the organization's entity type, or null when the title matches none. */
    role: text("role"),
    function: text("function", { enum: jobFunctions }).notNull(),
    seniority: text("seniority", { enum: seniorities }).notNull(),
    decisionRole: text("decision_role", { enum: decisionRoles }).notNull(),
    status: text("status", { enum: employmentStatuses }).notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull(),
    lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    unique("employments_tenant_id_key").on(t.tenantId, t.id),
    unique("employments_role_key").on(t.tenantId, t.personId, t.organizationId, t.titleKey),
    index("employments_organization_idx").on(t.tenantId, t.organizationId),
    index("employments_expiry_idx").on(t.tenantId, t.lastVerifiedAt).where(sql`${t.status} = 'active'`),
    foreignKey({ name: "employments_person_id_fk", columns: [t.tenantId, t.personId], foreignColumns: [people.tenantId, people.id] }),
    foreignKey({ name: "employments_organization_id_fk", columns: [t.tenantId, t.organizationId], foreignColumns: [organizations.tenantId, organizations.id] }),
    check("employments_ended", sql`(${t.status} = 'departed') = (${t.endedAt} IS NOT NULL)`),
  ],
);

/** What a source said about a role and when. Status is computed from these rows, so they are kept for the role's life. */
export const employmentObservations = pgTable(
  "employment_observations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId().references(() => tenants.id),
    employmentId: uuid("employment_id").notNull(),
    kind: text("kind", { enum: roleObservationKinds }).notNull(),
    sourceUrl: text("source_url").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    snapshotHash: text("snapshot_hash").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("employment_observations_key").on(t.tenantId, t.employmentId, t.kind, t.sourceUrl, t.observedAt),
    index("employment_observations_source_idx").on(t.tenantId, t.sourceUrl),
    foreignKey({
      name: "employment_observations_employment_id_fk",
      columns: [t.tenantId, t.employmentId],
      foreignColumns: [employments.tenantId, employments.id],
    }).onDelete("cascade"),
  ],
);

export const relationshipKinds = ["parent_of", "franchise_of", "affiliate_of"] as const;

/** A typed edge between two organizations, read as "from <kind> to": a group is `parent_of` its rooftops. */
export const organizationRelationships = pgTable(
  "organization_relationships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId().references(() => tenants.id),
    fromOrganizationId: uuid("from_organization_id").notNull(),
    toOrganizationId: uuid("to_organization_id").notNull(),
    kind: text("kind", { enum: relationshipKinds }).notNull(),
    validFrom: timestamp("valid_from", { withTimezone: true }),
    validTo: timestamp("valid_to", { withTimezone: true }),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("organization_relationships_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("organization_relationships_current_key")
      .on(t.tenantId, t.fromOrganizationId, t.toOrganizationId, t.kind)
      .where(sql`${t.validTo} IS NULL`),
    index("organization_relationships_to_idx").on(t.tenantId, t.toOrganizationId),
    foreignKey({ name: "organization_relationships_from_fk", columns: [t.tenantId, t.fromOrganizationId], foreignColumns: [organizations.tenantId, organizations.id] }),
    foreignKey({ name: "organization_relationships_to_fk", columns: [t.tenantId, t.toOrganizationId], foreignColumns: [organizations.tenantId, organizations.id] }),
    check("organization_relationships_distinct", sql`${t.fromOrganizationId} <> ${t.toOrganizationId}`),
    check("organization_relationships_dates", sql`${t.validFrom} IS NULL OR ${t.validTo} IS NULL OR ${t.validTo} >= ${t.validFrom}`),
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
    /** Whether the address works. Separate from consent and suppression, which decide whether it may be used. */
    deliverability: text("deliverability", { enum: deliverabilityStatuses }).notNull().default("unverified"),
    deliverabilityCheckedAt: timestamp("deliverability_checked_at", { withTimezone: true }),
    deliverabilityVerifier: text("deliverability_verifier"),
    /** Set when its person was erased: only the channel and normalized value remain, to honor the opt-out. */
    erasedAt: timestamp("erased_at", { withTimezone: true }),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    unique("contact_points_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("contact_points_value_key").on(t.tenantId, t.channel, t.normalizedValue),
    foreignKey({ name: "contact_points_organization_id_fk", columns: [t.tenantId, t.organizationId], foreignColumns: [organizations.tenantId, organizations.id] }),
    foreignKey({ name: "contact_points_person_id_fk", columns: [t.tenantId, t.personId], foreignColumns: [people.tenantId, people.id] }),
    check("contact_points_owner", sql`${t.organizationId} IS NOT NULL OR ${t.personId} IS NOT NULL OR ${t.erasedAt} IS NOT NULL`),
    check(
      "contact_points_erased",
      sql`${t.erasedAt} IS NULL OR (${t.organizationId} IS NULL AND ${t.personId} IS NULL AND ${t.value} = ${t.normalizedValue} AND cardinality(${t.permittedUses}) = 0 AND ${t.deliverability} = 'unverified' AND ${t.deliverabilityCheckedAt} IS NULL AND ${t.deliverabilityVerifier} IS NULL)`,
    ),
    index("contact_points_person_idx").on(t.tenantId, t.personId),
    index("contact_points_organization_idx").on(t.tenantId, t.organizationId),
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
    /** The layered entity type (REQ-028), such as `weddings.venue`; null when none is set. */
    entityType: text("entity_type"),
    /** Values of the type's fields, validated against the tenant's resolved type. */
    attributes: jsonb("attributes").$type<Record<string, unknown>>().notNull().default({}),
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
    check("leads_attributes_typed", sql`${t.entityType} IS NOT NULL OR ${t.attributes} = '{}'::jsonb`),
    check("leads_score_has_version", sql`${t.score} IS NULL OR ${t.scorerVersion} IS NOT NULL`),
  ],
);

/** One computed score. Rows are added, never changed, so a fit score and a propensity score sit side by side with their history. */
export const scores = pgTable(
  "scores",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId().references(() => tenants.id),
    entityType: text("entity_type", { enum: ["organization", "person", "lead"] }).notNull(),
    entityId: uuid("entity_id").notNull(),
    scorer: text("scorer").notNull(),
    scorerVersion: text("scorer_version").notNull(),
    value: numeric("value", { precision: 6, scale: 3 }).notNull(),
    confidence: numeric("confidence", { precision: 4, scale: 3 }).notNull(),
    breakdown: jsonb("breakdown").notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: text("created_by").notNull(),
  },
  (t) => [
    index("scores_entity_idx").on(t.tenantId, t.entityType, t.entityId, t.scorer, t.computedAt),
    check("scores_confidence_range", sql`${t.confidence} BETWEEN 0 AND 1`),
  ],
);

export const fieldProvenance = pgTable(
  "field_provenance",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId().references(() => tenants.id),
    entityType: text("entity_type", { enum: ["organization", "person", "contact_point", "lead", "employment", "organization_relationship"] }).notNull(),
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
    entityType: text("entity_type", { enum: ["organization", "person"] }).notNull(),
    reason: text("reason").notNull(),
    candidate: jsonb("candidate").notNull(),
    /** What makes a later sighting the same candidate, so it is asked about once. Set for people. */
    candidateKey: text("candidate_key"),
    matchedIds: uuid("matched_ids").array().notNull(),
    status: text("status", { enum: ["open", "merged", "created", "rejected"] }).notNull().default("open"),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    /** The organization or person the item was merged into or created as. */
    resolvedEntityId: uuid("resolved_entity_id"),
    resolvedBy: text("resolved_by"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    index("entity_review_items_open_idx").on(t.tenantId, t.status),
    index("entity_review_items_candidate_idx").on(t.tenantId, t.entityType, t.candidateKey, t.createdAt),
  ],
);

/**
 * What is remembered of an erased person, so that the next crawl does not quietly store them again (REQ-026):
 * keyed hashes of their name, one set per organization they had a role at and one for no organization. The key
 * is outside the database (ERASURE_MARKER_KEY), the tenant and the organization are inside the hash, and no
 * row points at an erasure, so the table alone says only how many markers a tenant has.
 */
export const erasedPersonMarkers = pgTable(
  "erased_person_markers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantId().references(() => tenants.id),
    /** HMAC-SHA256, hex. */
    nameHash: text("name_hash").notNull(),
    /** `name`: the first and last word of the name. `short`: that name with a shortened first word. */
    form: text("form", { enum: ["name", "short"] }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("erased_person_markers_key").on(t.tenantId, t.nameHash, t.form),
    check("erased_person_markers_form", sql`${t.form} IN ('name', 'short')`),
    check("erased_person_markers_hash", sql`${t.nameHash} ~ '^[0-9a-f]{64}$'`),
  ],
);

/**
 * One row for the whole database: a value made from ERASURE_MARKER_KEY by the first process that used it. A
 * process holding another key would hash names differently and store an erased person again without an error,
 * so it compares its own value with this one and refuses to write or erase people when they differ. The value
 * is a keyed hash of a constant and says nothing about anyone. Platform-wide, like `tool_stops`.
 */
export const erasureKeyCheck = pgTable(
  "erasure_key_check",
  {
    only: boolean("only").primaryKey().default(true),
    /** HMAC-SHA256 of a constant, hex. */
    keyCheck: text("key_check").notNull(),
    createdAt: createdAt(),
  },
  (t) => [check("erasure_key_check_only", sql`${t.only}`), check("erasure_key_check_hash", sql`${t.keyCheck} ~ '^[0-9a-f]{64}$'`)],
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
    /** The billable tool that was called, so an overrun can stop that tool everywhere. */
    tool: text("tool").notNull(),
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

/**
 * A platform-wide stop on one billable tool, opened when a call costs more than its stated maximum.
 * It protects the budgets that tenants share, so it belongs to no tenant and holds no tenant data
 * beyond which one's run opened it. An admin clears it once the tool's maximum is corrected.
 */
export const toolStops = pgTable(
  "tool_stops",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tool: text("tool").notNull(),
    reason: text("reason").notNull(),
    openedByTenantId: uuid("opened_by_tenant_id")
      .notNull()
      .references(() => tenants.id),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
    clearedBy: text("cleared_by"),
    clearedAt: timestamp("cleared_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("tool_stops_open_key").on(t.tool).where(sql`${t.clearedAt} IS NULL`),
    check("tool_stops_cleared_pair", sql`(${t.clearedBy} IS NULL) = (${t.clearedAt} IS NULL)`),
  ],
);

/** Consecutive failures of one tool in one run, counted across every workflow that shares the run. */
export const runToolFailures = pgTable(
  "run_tool_failures",
  {
    tenantId: tenantId().references(() => tenants.id),
    runId: uuid("run_id").notNull(),
    tool: text("tool").notNull(),
    consecutive: integer("consecutive").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.runId, t.tool] }),
    foreignKey({ name: "run_tool_failures_run_id_fk", columns: [t.tenantId, t.runId], foreignColumns: [runs.tenantId, runs.id] }),
  ],
);
