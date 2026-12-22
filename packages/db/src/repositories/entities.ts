import {
  normalizeContactValue,
  isSharedPlatformHost,
  normalizeDomain,
  normalizeOrganizationName,
  sourcedFieldSchema,
  toFieldErrors,
  contactChannels,
  contactPurposes,
  type SourcedField,
} from "@marketing-agents/core";
import { and, asc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Database, Queryable, Transaction } from "../client";
import { canonicalId } from "../ids";
import { ValidationError, VersionConflictError } from "../errors";
import { contactPoints, contracts, entityReviewItems, fieldProvenance, leads, organizations, people } from "../schema";
import { createdBy, refuse, requireTenant, type TenantContext } from "../tenant-context";
import { recordEvent } from "./events";

/**
 * The entity store. Every field value written here carries provenance (REQ-003): external facts
 * keep source URL, retrieval time, and snapshot hash; model-derived values keep sources,
 * confidence, and extractor version. Provenance rows are insert-only, so a merge never discards one.
 */

type EntityType = "organization" | "person" | "contact_point" | "lead";

const fieldsSchema = z.array(sourcedFieldSchema).min(1, "Every write carries at least one sourced field");

/** Operator provenance means a person entered the value, so only an operator may claim it. */
function assertProvenanceAllowed(ctx: TenantContext, fields: SourcedField[]): void {
  if (ctx.actor.kind === "operator") return;
  const claimed = fields.findIndex((field) => field.provenance.origin === "operator");
  if (claimed >= 0) {
    throw new ValidationError([
      { path: `fields.${claimed}.provenance.origin`, message: "Only an operator can record operator-entered values" },
    ]);
  }
}

function parseFields(ctx: TenantContext, fields: unknown, required: string[]): SourcedField[] {
  const parsed = fieldsSchema.safeParse(fields);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error, "fields"));
  assertProvenanceAllowed(ctx, parsed.data);
  const missing = required.filter((name) => fieldValue(parsed.data, name) === undefined);
  if (missing.length > 0) {
    throw new ValidationError(
      missing.map((name) => ({ path: `fields.${name}`, message: "This field needs a sourced, non-blank text value" })),
    );
  }
  return parsed.data;
}

function fieldValue(fields: SourcedField[], name: string): string | undefined {
  const value = fields.filter((field) => field.field === name).at(-1)?.value;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

async function insertProvenance(
  tx: Queryable,
  ctx: TenantContext,
  entityType: EntityType,
  entityId: string,
  fields: SourcedField[],
): Promise<void> {
  assertProvenanceAllowed(ctx, fields);
  await tx.insert(fieldProvenance).values(
    fields.map((field) => {
      const p = field.provenance;
      return {
        tenantId: ctx.tenantId,
        entityType,
        entityId,
        field: field.field,
        value: (field.value ?? null) as unknown,
        origin: p.origin,
        sourceUrl: p.origin === "external" ? p.sourceUrl : null,
        retrievedAt: p.origin === "external" ? p.retrievedAt : null,
        snapshotHash: p.origin === "external" ? p.snapshotHash : null,
        sources: p.origin === "model" ? p.sources : null,
        confidence: p.origin === "model" ? p.confidence.toFixed(3) : null,
        extractorVersion: p.origin === "model" ? p.extractorVersion : null,
        createdBy: createdBy(ctx),
      };
    }),
  );
}

export async function listProvenance(db: Queryable, ctx: TenantContext, entityType: EntityType, entityId: string) {
  requireTenant(ctx, "listProvenance");
  return db
    .select()
    .from(fieldProvenance)
    .where(
      and(
        eq(fieldProvenance.tenantId, ctx.tenantId),
        eq(fieldProvenance.entityType, entityType),
        eq(fieldProvenance.entityId, entityId),
      ),
    )
    .orderBy(asc(fieldProvenance.createdAt), asc(fieldProvenance.field));
}

// ---------------------------------------------------------------- organizations

export type OrganizationRow = typeof organizations.$inferSelect;

export type OrganizationWriteResult =
  | { outcome: "created"; organizationId: string }
  | { outcome: "merged"; organizationId: string }
  | { outcome: "review"; reviewItemId: string; matchedIds: string[] };

interface OrganizationIdentity {
  name: string;
  normalizedName: string;
  normalizedDomain: string | null;
  registryId: string | null;
  placeId: string | null;
}

type IdentityKeys = Pick<OrganizationIdentity, "normalizedDomain" | "registryId" | "placeId">;

function identityKeys(fields: SourcedField[]): IdentityKeys {
  const domainInput = fieldValue(fields, "domain") ?? fieldValue(fields, "website");
  const domain = domainInput ? normalizeDomain(domainInput) : null;
  if (domainInput && !domain) {
    throw new ValidationError([{ path: "fields.domain", message: "Not a domain or website address" }]);
  }
  // A page on a shared platform (facebook.com/alpha) does not identify one business, so its host
  // is kept as a field value but never used as a merge key.
  const normalizedDomain = domain && !isSharedPlatformHost(domain) ? domain : null;
  return { normalizedDomain, registryId: fieldValue(fields, "registryId") ?? null, placeId: fieldValue(fields, "placeId") ?? null };
}

function organizationIdentity(fields: SourcedField[]): OrganizationIdentity {
  const name = fieldValue(fields, "name")!;
  return { name, normalizedName: normalizeOrganizationName(name), ...identityKeys(fields) };
}

async function lockOrganizations(tx: Transaction, tenantId: string) {
  // One writer at a time per tenant for organization identity, so two sources cannot both create the same company.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`organizations:${tenantId}`}))`);
}

/**
 * Write an organization from one source. Merges deterministically on normalized domain, registry
 * ID, or place ID; a name-only or conflicting match goes to the review queue instead of guessing.
 */
export async function writeOrganization(
  db: Database,
  ctx: TenantContext,
  input: { fields: unknown },
): Promise<OrganizationWriteResult> {
  requireTenant(ctx, "writeOrganization");
  const fields = parseFields(ctx, input.fields, ["name"]);
  const identity = organizationIdentity(fields);
  return db.transaction(async (tx) => {
    await lockOrganizations(tx, ctx.tenantId);
    const keyMatches: SQL[] = [];
    if (identity.normalizedDomain) keyMatches.push(eq(organizations.normalizedDomain, identity.normalizedDomain));
    if (identity.registryId) keyMatches.push(eq(organizations.registryId, identity.registryId));
    if (identity.placeId) keyMatches.push(eq(organizations.placeId, identity.placeId));
    const byKey = keyMatches.length
      ? await tx
          .select()
          .from(organizations)
          .where(and(eq(organizations.tenantId, ctx.tenantId), or(...keyMatches)))
      : [];

    const conflicting = byKey.filter(
      (row) =>
        (identity.normalizedDomain && row.normalizedDomain && row.normalizedDomain !== identity.normalizedDomain) ||
        (identity.registryId && row.registryId && row.registryId !== identity.registryId) ||
        (identity.placeId && row.placeId && row.placeId !== identity.placeId),
    );
    if (byKey.length === 1 && conflicting.length === 0) {
      const target = byKey[0]!;
      await tx
        .update(organizations)
        .set({
          normalizedDomain: target.normalizedDomain ?? identity.normalizedDomain,
          registryId: target.registryId ?? identity.registryId,
          placeId: target.placeId ?? identity.placeId,
          updatedAt: sql`now()`,
          version: sql`${organizations.version} + 1`,
        })
        .where(and(eq(organizations.tenantId, ctx.tenantId), eq(organizations.id, target.id)));
      await insertProvenance(tx, ctx, "organization", target.id, fields);
      await recordEvent(tx, ctx, { type: "organization.merged", subjectType: "organization", subjectId: target.id });
      return { outcome: "merged", organizationId: target.id };
    }

    let matchedIds = byKey.map((row) => row.id);
    let reason = "conflicting_identity_keys";
    if (byKey.length === 0) {
      const byName = await tx
        .select({ id: organizations.id })
        .from(organizations)
        .where(and(eq(organizations.tenantId, ctx.tenantId), eq(organizations.normalizedName, identity.normalizedName)));
      matchedIds = byName.map((row) => row.id);
      reason = "name_only_match";
    }
    if (matchedIds.length > 0) {
      const [item] = await tx
        .insert(entityReviewItems)
        .values({
          tenantId: ctx.tenantId,
          entityType: "organization",
          reason,
          candidate: { fields },
          matchedIds,
          createdBy: createdBy(ctx),
        })
        .returning({ id: entityReviewItems.id });
      await recordEvent(tx, ctx, {
        type: "organization.review_queued",
        subjectType: "entity_review_item",
        subjectId: item!.id,
        payload: { reason, matchedIds },
      });
      return { outcome: "review", reviewItemId: item!.id, matchedIds };
    }

    const [created] = await tx
      .insert(organizations)
      .values({ tenantId: ctx.tenantId, ...identity, createdBy: createdBy(ctx) })
      .returning({ id: organizations.id });
    await insertProvenance(tx, ctx, "organization", created!.id, fields);
    await recordEvent(tx, ctx, { type: "organization.created", subjectType: "organization", subjectId: created!.id });
    return { outcome: "created", organizationId: created!.id };
  });
}

export async function getOrganization(db: Queryable, ctx: TenantContext, id: string): Promise<OrganizationRow> {
  requireTenant(ctx, "getOrganization");
  const [row] = await db
    .select()
    .from(organizations)
    .where(and(eq(organizations.tenantId, ctx.tenantId), eq(organizations.id, id)));
  return row ?? refuse(db, ctx, "organization", id, "getOrganization");
}

export async function listOrganizations(db: Queryable, ctx: TenantContext, limit = 100): Promise<OrganizationRow[]> {
  requireTenant(ctx, "listOrganizations");
  return db
    .select()
    .from(organizations)
    .where(eq(organizations.tenantId, ctx.tenantId))
    .orderBy(asc(organizations.name))
    .limit(Math.min(limit, 500));
}

/** Add sourced field values to an existing organization; a sourced `name` also renames it. */
export async function addOrganizationFields(
  db: Database,
  ctx: TenantContext,
  id: string,
  input: { fields: unknown; expectedVersion?: number },
): Promise<OrganizationRow> {
  requireTenant(ctx, "addOrganizationFields");
  id = canonicalId(id);
  const fields = parseFields(ctx, input.fields, []);
  await getOrganization(db, ctx, id);
  return db.transaction(async (tx) => {
    await lockOrganizations(tx, ctx.tenantId);
    const name = fieldValue(fields, "name");
    const conditions = [eq(organizations.tenantId, ctx.tenantId), eq(organizations.id, id)];
    if (input.expectedVersion !== undefined) conditions.push(eq(organizations.version, input.expectedVersion));
    const [row] = await tx
      .update(organizations)
      .set({
        ...(name ? { name, normalizedName: normalizeOrganizationName(name) } : {}),
        updatedAt: sql`now()`,
        version: sql`${organizations.version} + 1`,
      })
      .where(and(...conditions))
      .returning();
    if (!row) throw new VersionConflictError(`Organization ${id} changed since version ${input.expectedVersion}`);
    // A newly sourced domain, registry ID, or place ID becomes a merge key, as in writeOrganization.
    const promoted = await promoteIdentityKeys(tx, ctx, id, identityKeys(fields));
    await insertProvenance(tx, ctx, "organization", id, fields);
    await recordEvent(tx, ctx, { type: "organization.updated", subjectType: "organization", subjectId: id });
    return promoted ?? row;
  });
}

// ---------------------------------------------------------------- review queue

export type ReviewItemRow = typeof entityReviewItems.$inferSelect;

export async function listOpenReviewItems(db: Queryable, ctx: TenantContext): Promise<ReviewItemRow[]> {
  requireTenant(ctx, "listOpenReviewItems");
  return db
    .select()
    .from(entityReviewItems)
    .where(and(eq(entityReviewItems.tenantId, ctx.tenantId), eq(entityReviewItems.status, "open")))
    .orderBy(asc(entityReviewItems.createdAt));
}

/** Resolve a queued organization: merge it into one of its matches, create it as new, or reject it. */
export async function resolveOrganizationReview(
  db: Database,
  ctx: TenantContext,
  itemId: string,
  decision: { action: "merge"; organizationId: string } | { action: "create" } | { action: "reject" },
): Promise<ReviewItemRow> {
  requireTenant(ctx, "resolveOrganizationReview");
  if (decision.action === "merge") decision = { ...decision, organizationId: canonicalId(decision.organizationId, "organizationId") };
  const [item] = await db
    .select()
    .from(entityReviewItems)
    .where(and(eq(entityReviewItems.tenantId, ctx.tenantId), eq(entityReviewItems.id, itemId)));
  if (!item) return refuse(db, ctx, "entity_review_item", itemId, "resolveOrganizationReview");
  if (decision.action === "merge" && !item.matchedIds.includes(decision.organizationId)) {
    throw new ValidationError([{ path: "organizationId", message: "Merge only into one of the matched organizations" }]);
  }
  const fields = parseFields(ctx, reviveDates((item.candidate as { fields: unknown }).fields), ["name"]);
  return db.transaction(async (tx) => {
    await lockOrganizations(tx, ctx.tenantId);
    // Re-read under the lock, so two operators cannot both resolve the same item.
    const [current] = await tx
      .select({ status: entityReviewItems.status })
      .from(entityReviewItems)
      .where(and(eq(entityReviewItems.tenantId, ctx.tenantId), eq(entityReviewItems.id, itemId)))
      .for("update");
    if (current!.status !== "open") throw new VersionConflictError(`Review item ${itemId} is already ${current!.status}`);
    let organizationId: string | undefined;
    if (decision.action === "merge") {
      organizationId = decision.organizationId;
      await promoteIdentityKeys(tx, ctx, organizationId, organizationIdentity(fields));
      await insertProvenance(tx, ctx, "organization", organizationId, fields);
    } else if (decision.action === "create") {
      const identity = organizationIdentity(fields);
      await assertIdentityKeysFree(tx, ctx, identity);
      const [created] = await tx
        .insert(organizations)
        .values({ tenantId: ctx.tenantId, ...identity, createdBy: createdBy(ctx) })
        .returning({ id: organizations.id });
      organizationId = created!.id;
      await insertProvenance(tx, ctx, "organization", organizationId, fields);
    }
    const status = decision.action === "merge" ? "merged" : decision.action === "create" ? "created" : "rejected";
    const [updated] = await tx
      .update(entityReviewItems)
      .set({ status, resolvedBy: createdBy(ctx), resolvedAt: sql`now()` })
      .where(and(eq(entityReviewItems.tenantId, ctx.tenantId), eq(entityReviewItems.id, itemId)))
      .returning();
    await recordEvent(tx, ctx, {
      type: "organization.review_resolved",
      subjectType: "entity_review_item",
      subjectId: itemId,
      payload: { status, organizationId: organizationId ?? null },
    });
    return updated!;
  });
}

/**
 * Fill an organization's missing identity keys from a merged candidate, as the automatic merge does.
 * Existing keys are kept. A key that another organization in the tenant already holds is a conflict.
 */
/** Refuse identity keys that another organization in the tenant already holds. */
async function assertIdentityKeysFree(tx: Transaction, ctx: TenantContext, identity: IdentityKeys, exceptId?: string) {
  const keys = [
    ["normalizedDomain", organizations.normalizedDomain, identity.normalizedDomain],
    ["registryId", organizations.registryId, identity.registryId],
    ["placeId", organizations.placeId, identity.placeId],
  ] as const;
  for (const [name, column, candidate] of keys) {
    if (!candidate) continue;
    const [holder] = await tx
      .select({ id: organizations.id })
      .from(organizations)
      .where(and(eq(organizations.tenantId, ctx.tenantId), eq(column, candidate)));
    if (holder && holder.id !== exceptId) {
      throw new ValidationError([
        { path: `fields.${name}`, message: `Organization ${holder.id} already has this ${name}; merge into it or reject the item` },
      ]);
    }
  }
}

async function promoteIdentityKeys(
  tx: Transaction,
  ctx: TenantContext,
  organizationId: string,
  identity: IdentityKeys,
): Promise<OrganizationRow | null> {
  const [target] = await tx
    .select()
    .from(organizations)
    .where(and(eq(organizations.tenantId, ctx.tenantId), eq(organizations.id, organizationId)));
  if (!target) throw new ValidationError([{ path: "organizationId", message: "That organization is not in this tenant" }]);
  // Every supplied key must be free of other organizations, even one the target already has a
  // value for: a candidate whose domain belongs to B cannot be merged into A.
  await assertIdentityKeysFree(tx, ctx, identity, organizationId);
  const missing: IdentityKeys = {
    normalizedDomain: target.normalizedDomain ? null : identity.normalizedDomain,
    registryId: target.registryId ? null : identity.registryId,
    placeId: target.placeId ? null : identity.placeId,
  };
  const updates = Object.fromEntries(Object.entries(missing).filter(([, value]) => value)) as Partial<IdentityKeys>;
  if (Object.keys(updates).length === 0) return null;
  const [row] = await tx
    .update(organizations)
    .set({ ...updates, updatedAt: sql`now()`, version: sql`${organizations.version} + 1` })
    .where(and(eq(organizations.tenantId, ctx.tenantId), eq(organizations.id, organizationId)))
    .returning();
  return row!;
}

/** JSON columns hold dates as ISO strings; turn provenance timestamps back into dates before validation. */
function reviveDates(fields: unknown): unknown {
  if (!Array.isArray(fields)) return fields;
  return fields.map((field) => {
    const provenance = (field as { provenance?: Record<string, unknown> }).provenance;
    if (provenance && typeof provenance.retrievedAt === "string") {
      return { ...field, provenance: { ...provenance, retrievedAt: new Date(provenance.retrievedAt) } };
    }
    return field;
  });
}

// ---------------------------------------------------------------- people

export type PersonRow = typeof people.$inferSelect;

export async function createPerson(
  db: Database,
  ctx: TenantContext,
  input: { organizationId?: string; fields: unknown },
): Promise<PersonRow> {
  requireTenant(ctx, "createPerson");
  const fields = parseFields(ctx, input.fields, ["fullName"]);
  if (input.organizationId) await getOrganization(db, ctx, input.organizationId);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(people)
      .values({
        tenantId: ctx.tenantId,
        organizationId: input.organizationId ?? null,
        fullName: fieldValue(fields, "fullName")!,
        roleTitle: fieldValue(fields, "roleTitle") ?? null,
        createdBy: createdBy(ctx),
      })
      .returning();
    await insertProvenance(tx, ctx, "person", row!.id, fields);
    await recordEvent(tx, ctx, { type: "person.created", subjectType: "person", subjectId: row!.id });
    return row!;
  });
}

export async function getPerson(db: Queryable, ctx: TenantContext, id: string): Promise<PersonRow> {
  requireTenant(ctx, "getPerson");
  const [row] = await db
    .select()
    .from(people)
    .where(and(eq(people.tenantId, ctx.tenantId), eq(people.id, id)));
  return row ?? refuse(db, ctx, "person", id, "getPerson");
}

// ---------------------------------------------------------------- contact points

export type ContactPointRow = typeof contactPoints.$inferSelect;

export const contactPointInputSchema = z
  .object({
    organizationId: z.string().uuid().optional(),
    personId: z.string().uuid().optional(),
    channel: z.enum(contactChannels),
    value: z.string().trim().min(1),
    /** ISO 3166-1 country for reading a phone number written without a country code, such as `US`. */
    region: z.string().regex(/^[A-Z]{2}$/, "Use a two-letter country code").optional(),
    /** How the route was obtained, for example `published_on_business_site` or `inbound_form`. */
    obtainedVia: z.string().regex(/^[a-z][a-z_]*$/),
    permittedUses: z.array(z.enum(contactPurposes)).min(1),
    provenance: sourcedFieldSchema.shape.provenance,
  })
  .strict()
  .refine((value) => value.organizationId || value.personId, {
    message: "A contact point belongs to an organization or a person",
    path: ["organizationId"],
  });

/**
 * Record a contact point. The same value on the same channel resolves to the existing point and
 * adds this source's provenance; how it was obtained and what it permits are kept from the first write.
 */
export async function writeContactPoint(
  db: Database,
  ctx: TenantContext,
  input: z.input<typeof contactPointInputSchema>,
): Promise<{ contactPoint: ContactPointRow; created: boolean }> {
  requireTenant(ctx, "writeContactPoint");
  const parsed = contactPointInputSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const value = parsed.data;
  if (value.organizationId) await getOrganization(db, ctx, value.organizationId);
  if (value.personId) await getPerson(db, ctx, value.personId);
  const normalizedValue = normalizeContactValue(value.channel, value.value, { region: value.region });
  // Values like "unknown" for a phone would all collapse to one key and share consent history.
  if (!normalizedValue || !/[\p{L}\p{N}]/u.test(normalizedValue)) {
    const hint =
      value.channel === "phone" && !value.region && !value.value.trim().startsWith("+")
        ? "; give a country code or a region"
        : "";
    throw new ValidationError([{ path: "value", message: `That is not a usable ${value.channel} value${hint}` }]);
  }
  const sourced: SourcedField[] = [{ field: "value", value: value.value, provenance: value.provenance }];
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(contactPoints)
      .values({
        tenantId: ctx.tenantId,
        organizationId: value.organizationId ?? null,
        personId: value.personId ?? null,
        channel: value.channel,
        value: value.value,
        normalizedValue,
        obtainedVia: value.obtainedVia,
        permittedUses: value.permittedUses,
        createdBy: createdBy(ctx),
      })
      .onConflictDoNothing({ target: [contactPoints.tenantId, contactPoints.channel, contactPoints.normalizedValue] })
      .returning();
    const created = inserted.length > 0;
    const [row] = created
      ? inserted
      : await tx
          .select()
          .from(contactPoints)
          .where(
            and(
              eq(contactPoints.tenantId, ctx.tenantId),
              eq(contactPoints.channel, value.channel),
              eq(contactPoints.normalizedValue, normalizedValue),
            ),
          );
    await insertProvenance(tx, ctx, "contact_point", row!.id, sourced);
    await recordEvent(tx, ctx, {
      type: created ? "contact_point.created" : "contact_point.resourced",
      subjectType: "contact_point",
      subjectId: row!.id,
      payload: { channel: value.channel, obtainedVia: value.obtainedVia },
    });
    return { contactPoint: row!, created };
  });
}

export async function getContactPoint(db: Queryable, ctx: TenantContext, id: string): Promise<ContactPointRow> {
  requireTenant(ctx, "getContactPoint");
  const [row] = await db
    .select()
    .from(contactPoints)
    .where(and(eq(contactPoints.tenantId, ctx.tenantId), eq(contactPoints.id, id)));
  return row ?? refuse(db, ctx, "contact_point", id, "getContactPoint");
}

// ---------------------------------------------------------------- leads

export type LeadRow = typeof leads.$inferSelect;

export async function createLead(
  db: Database,
  ctx: TenantContext,
  input: { audienceSpecId: string; organizationId?: string; personId?: string; nextAction?: string },
): Promise<LeadRow> {
  requireTenant(ctx, "createLead");
  if (!input.organizationId && !input.personId) {
    throw new ValidationError([{ path: "organizationId", message: "A lead is for an organization or a person" }]);
  }
  const [audience] = await db
    .select({ kind: contracts.kind })
    .from(contracts)
    .where(and(eq(contracts.tenantId, ctx.tenantId), eq(contracts.contractId, input.audienceSpecId)));
  if (!audience) return refuse(db, ctx, "contract", input.audienceSpecId, "createLead");
  if (audience.kind !== "audience_spec") {
    throw new ValidationError([{ path: "audienceSpecId", message: "A lead's audience must be an audience spec" }]);
  }
  if (input.organizationId) await getOrganization(db, ctx, input.organizationId);
  if (input.personId) await getPerson(db, ctx, input.personId);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(leads)
      .values({
        tenantId: ctx.tenantId,
        audienceSpecId: input.audienceSpecId,
        organizationId: input.organizationId ?? null,
        personId: input.personId ?? null,
        nextAction: input.nextAction ?? null,
        createdBy: createdBy(ctx),
      })
      .returning();
    await recordEvent(tx, ctx, { type: "lead.created", subjectType: "lead", subjectId: row!.id });
    return row!;
  });
}

export async function getLead(db: Queryable, ctx: TenantContext, id: string): Promise<LeadRow> {
  requireTenant(ctx, "getLead");
  const [row] = await db
    .select()
    .from(leads)
    .where(and(eq(leads.tenantId, ctx.tenantId), eq(leads.id, id)));
  return row ?? refuse(db, ctx, "lead", id, "getLead");
}

/** Move a lead to a new stage, refusing a write based on a stale version. */
export async function setLeadStage(
  db: Database,
  ctx: TenantContext,
  id: string,
  input: { stage: string; expectedVersion: number },
): Promise<LeadRow> {
  requireTenant(ctx, "setLeadStage");
  const current = await getLead(db, ctx, id);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(leads)
      .set({ stage: input.stage, updatedAt: sql`now()`, version: sql`${leads.version} + 1` })
      .where(and(eq(leads.tenantId, ctx.tenantId), eq(leads.id, id), eq(leads.version, input.expectedVersion)))
      .returning();
    if (!row) throw new VersionConflictError(`Lead ${id} changed since version ${input.expectedVersion}`);
    await recordEvent(tx, ctx, {
      type: "lead.stage_changed",
      subjectType: "lead",
      subjectId: id,
      payload: { from: current.stage, to: input.stage },
    });
    return row;
  });
}

export async function countByTenant(db: Queryable, ctx: TenantContext) {
  requireTenant(ctx, "countByTenant");
  const count = (table: typeof organizations | typeof people | typeof contactPoints | typeof leads) =>
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(table)
      .where(eq(table.tenantId, ctx.tenantId))
      .then((rows) => rows[0]?.n ?? 0);
  const [orgs, persons, points, leadCount, reviews] = await Promise.all([
    count(organizations),
    count(people),
    count(contactPoints),
    count(leads),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(entityReviewItems)
      .where(and(eq(entityReviewItems.tenantId, ctx.tenantId), inArray(entityReviewItems.status, ["open"])))
      .then((rows) => rows[0]?.n ?? 0),
  ]);
  return { organizations: orgs, people: persons, contactPoints: points, leads: leadCount, openReviews: reviews };
}
