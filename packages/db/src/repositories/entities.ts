import {
  entityTypeRegistry,
  isSharedMailbox,
  normalizeContactValue,
  nextDeliverability,
  normalizePersonName,
  personMatchKey,
  deliverabilityStatuses,
  isSharedPlatformHost,
  normalizeDomain,
  normalizeOrganizationName,
  sourcedFieldSchema,
  toFieldErrors,
  contactChannels,
  contactPurposes,
  type EntityTypeRegistry,
  type SourcedField,
} from "@marketing-agents/core";
import { and, asc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Database, Queryable, Transaction } from "../client";
import { refuseFutureTime } from "../clock";
import { canonicalId } from "../ids";
import { ValidationError, VersionConflictError } from "../errors";
import { contactPoints, contracts, entityReviewItems, fieldProvenance, leads, organizations, people, type GeoPoint } from "../schema";
import { createdBy, refuse, requireOperatorActor, requireTenant, type TenantContext } from "../tenant-context";
import { applyEntityType, getEntityType, remapRoles, typeRelation } from "./entity-types";
import { namedLikeErased, verifiedErasureKey } from "./erasure-markers";
import { recordEvent } from "./events";
import { lockPeople } from "./people-lock";
import { fieldValue, insertProvenance, parseFields, reviveDates, type ProvenanceSubject } from "./provenance";

/**
 * The entity store. Every field value written here carries provenance (REQ-003): external facts
 * keep source URL, retrieval time, and snapshot hash; model-derived values keep sources,
 * confidence, and extractor version. Provenance rows are insert-only, so a merge never discards one.
 */

export async function listProvenance(db: Queryable, ctx: TenantContext, entityType: ProvenanceSubject, entityId: string) {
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
  // An email address says where mail is hosted, not which business it is: two businesses on one mail
  // provider would merge. It stays as a sourced value and is never a merge key, and it does not hide a
  // website given beside it.
  const isEmail = (value: string) => value.includes("@") && !value.includes("/");
  const domainInput = [fieldValue(fields, "domain"), fieldValue(fields, "website")].find((value) => value !== undefined && !isEmail(value));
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

const locationSchema = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).strict();

/** The address and map point among the sourced fields, when given. */
function organizationPlace(fields: SourcedField[]): { address?: string; location?: GeoPoint } {
  const address = fieldValue(fields, "address");
  const raw = fields.filter((field) => field.field === "location").at(-1)?.value;
  if (raw === undefined) return { address };
  const location = locationSchema.safeParse(raw);
  if (!location.success) throw new ValidationError(toFieldErrors(location.error, "fields.location"));
  return { address, location: location.data };
}

async function lockOrganizations(tx: Transaction, tenantId: string) {
  // One writer at a time per tenant for organization identity, so two sources cannot both create the same company.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`organizations:${tenantId}`}))`);
}

/**
 * Write an organization from one source. Merges deterministically on normalized domain, registry
 * ID, or place ID; a name-only or conflicting match goes to the review queue instead of guessing.
 * With an `entityType`, fields named `attributes.<key>` are checked against the tenant's active type.
 */
export async function writeOrganization(
  db: Database,
  ctx: TenantContext,
  input: { entityType?: string; fields: unknown },
  registry: EntityTypeRegistry = entityTypeRegistry,
): Promise<OrganizationWriteResult> {
  requireTenant(ctx, "writeOrganization");
  const fields = parseFields(ctx, input.fields, ["name"]);
  const identity = organizationIdentity(fields);
  const place = organizationPlace(fields);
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
    // A candidate seen under a type the stored one inherits from is the same record seen less precisely, and
    // merges. Any other difference in type, a more specific one included, is for an operator to decide.
    let otherType = false;
    for (const row of byKey) {
      if (!input.entityType || !row.entityType || row.entityType === input.entityType) continue;
      if ((await typeRelation(tx, ctx, row.entityType, input.entityType, registry)) !== "more_general") otherType = true;
    }
    if (byKey.length === 1 && conflicting.length === 0 && !otherType) {
      const target = byKey[0]!;
      const typed = await applyEntityType(tx, ctx, "organization", target, { entityType: input.entityType, fields, overwrite: false }, registry);
      await tx
        .update(organizations)
        .set({
          normalizedDomain: target.normalizedDomain ?? identity.normalizedDomain,
          registryId: target.registryId ?? identity.registryId,
          placeId: target.placeId ?? identity.placeId,
          address: target.address ?? place.address ?? null,
          location: target.location ?? place.location ?? null,
          ...typed,
          updatedAt: sql`now()`,
          version: sql`${organizations.version} + 1`,
        })
        .where(and(eq(organizations.tenantId, ctx.tenantId), eq(organizations.id, target.id)));
      await insertProvenance(tx, ctx, "organization", target.id, fields);
      await mapRolesOfNewType(tx, ctx, target, typed.entityType, registry);
      await recordEvent(tx, ctx, { type: "organization.merged", subjectType: "organization", subjectId: target.id });
      return { outcome: "merged", organizationId: target.id };
    }

    let matchedIds = byKey.map((row) => row.id);
    let reason = conflicting.length === 0 && otherType ? "conflicting_entity_type" : "conflicting_identity_keys";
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
          candidate: { fields, ...(input.entityType ? { entityType: input.entityType } : {}) },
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

    const organizationId = await insertOrganization(tx, ctx, identity, input.entityType, fields, registry);
    await recordEvent(tx, ctx, { type: "organization.created", subjectType: "organization", subjectId: organizationId });
    return { outcome: "created", organizationId };
  });
}

async function insertOrganization(
  tx: Transaction,
  ctx: TenantContext,
  identity: OrganizationIdentity,
  entityType: string | undefined,
  fields: SourcedField[],
  registry: EntityTypeRegistry,
): Promise<string> {
  const typed = await applyEntityType(tx, ctx, "organization", UNTYPED, { entityType, fields, overwrite: true }, registry);
  const [created] = await tx
    .insert(organizations)
    .values({ tenantId: ctx.tenantId, ...identity, ...organizationPlace(fields), ...typed, createdBy: createdBy(ctx) })
    .returning({ id: organizations.id });
  await insertProvenance(tx, ctx, "organization", created!.id, fields);
  return created!.id;
}

const UNTYPED = { entityType: null, attributes: {} };

/** When an organization gets its type, titles already stored for it can be read through that type's roles. */
async function mapRolesOfNewType(
  tx: Transaction,
  ctx: TenantContext,
  before: Pick<OrganizationRow, "id" | "entityType">,
  entityType: string | null,
  registry: EntityTypeRegistry,
): Promise<void> {
  if (!entityType || before.entityType === entityType) return;
  const type = await getEntityType(tx, ctx, entityType, registry);
  if (type) await remapRoles(tx, ctx, type, before.id);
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

/** Add sourced field values to an existing organization. A sourced name, address, location, or attribute replaces the stored one. */
export async function addOrganizationFields(
  db: Database,
  ctx: TenantContext,
  id: string,
  input: { entityType?: string; fields: unknown; expectedVersion?: number },
  registry: EntityTypeRegistry = entityTypeRegistry,
): Promise<OrganizationRow> {
  requireTenant(ctx, "addOrganizationFields");
  id = canonicalId(id);
  const fields = parseFields(ctx, input.fields, []);
  const place = organizationPlace(fields);
  await getOrganization(db, ctx, id);
  return db.transaction(async (tx) => {
    await lockOrganizations(tx, ctx.tenantId);
    const [current] = await tx
      .select()
      .from(organizations)
      .where(and(eq(organizations.tenantId, ctx.tenantId), eq(organizations.id, id)));
    // An operator may move a record to a type that inherits from its own; an agent's edit may not.
    const specialize = ctx.actor.kind === "operator";
    const typed = await applyEntityType(tx, ctx, "organization", current!, { entityType: input.entityType, fields, overwrite: true, specialize }, registry);
    const name = fieldValue(fields, "name");
    const conditions = [eq(organizations.tenantId, ctx.tenantId), eq(organizations.id, id)];
    if (input.expectedVersion !== undefined) conditions.push(eq(organizations.version, input.expectedVersion));
    const [row] = await tx
      .update(organizations)
      .set({
        ...(name ? { name, normalizedName: normalizeOrganizationName(name) } : {}),
        ...(place.address ? { address: place.address } : {}),
        ...(place.location ? { location: place.location } : {}),
        ...typed,
        updatedAt: sql`now()`,
        version: sql`${organizations.version} + 1`,
      })
      .where(and(...conditions))
      .returning();
    if (!row) throw new VersionConflictError(`Organization ${id} changed since version ${input.expectedVersion}`);
    // A newly sourced domain, registry ID, or place ID becomes a merge key, as in writeOrganization.
    const promoted = await promoteIdentityKeys(tx, ctx, id, identityKeys(fields));
    await insertProvenance(tx, ctx, "organization", id, fields);
    await mapRolesOfNewType(tx, ctx, current!, typed.entityType, registry);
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
  registry: EntityTypeRegistry = entityTypeRegistry,
): Promise<ReviewItemRow> {
  requireTenant(ctx, "resolveOrganizationReview");
  // Whether two records are one organization is for a person to decide, and a merge cannot be undone.
  requireOperatorActor(ctx, "resolve a queued match");
  if (decision.action === "merge") decision = { ...decision, organizationId: canonicalId(decision.organizationId, "organizationId") };
  const [item] = await db
    .select()
    .from(entityReviewItems)
    .where(and(eq(entityReviewItems.tenantId, ctx.tenantId), eq(entityReviewItems.id, itemId)));
  if (!item) return refuse(db, ctx, "entity_review_item", itemId, "resolveOrganizationReview");
  if (item.entityType !== "organization") throw new ValidationError([{ path: "itemId", message: "This item is about a person" }]);
  if (decision.action === "merge" && !item.matchedIds.includes(decision.organizationId)) {
    throw new ValidationError([{ path: "organizationId", message: "Merge only into one of the matched organizations" }]);
  }
  const candidate = item.candidate as { fields: unknown; entityType?: string };
  const fields = parseFields(ctx, reviveDates(candidate.fields), ["name"]);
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
      await fillOrganization(tx, ctx, organizationId, candidate.entityType, fields, registry);
      await insertProvenance(tx, ctx, "organization", organizationId, fields);
    } else if (decision.action === "create") {
      const identity = organizationIdentity(fields);
      await assertIdentityKeysFree(tx, ctx, identity);
      organizationId = await insertOrganization(tx, ctx, identity, candidate.entityType, fields, registry);
    }
    const status = decision.action === "merge" ? "merged" : decision.action === "create" ? "created" : "rejected";
    const [updated] = await tx
      .update(entityReviewItems)
      .set({ status, resolvedEntityId: organizationId ?? null, resolvedBy: createdBy(ctx), resolvedAt: sql`now()` })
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

/** Fill an organization's empty place, type, and attributes from a merged candidate. Stored values are kept. */
async function fillOrganization(
  tx: Transaction,
  ctx: TenantContext,
  organizationId: string,
  entityType: string | undefined,
  fields: SourcedField[],
  registry: EntityTypeRegistry,
): Promise<void> {
  const [target] = await tx
    .select()
    .from(organizations)
    .where(and(eq(organizations.tenantId, ctx.tenantId), eq(organizations.id, organizationId)));
  const place = organizationPlace(fields);
  // The operator merged a candidate of another type. If its type inherits from the stored one (a venue, for a
  // stored business), the record moves to it and must fit it. A more general type leaves the stored one in place.
  // An unrelated type also leaves it, and the candidate's attributes, which belong to the other type, are kept
  // as provenance only.
  const relation = entityType && target!.entityType ? await typeRelation(tx, ctx, target!.entityType, entityType, registry) : "same";
  // A type the tenant has not approved cannot be placed: it may be a subtype of the stored one, which would move
  // the record. The merge is refused and the item stays open until the type is approved or the item rejected.
  if (relation === "unrelated" && !(await getEntityType(tx, ctx, entityType!, registry))) {
    throw new ValidationError([{ path: "entityType", message: `This tenant has no approved entity type for ${entityType}` }]);
  }
  const typed =
    relation === "unrelated"
      ? { entityType: target!.entityType, attributes: target!.attributes }
      : await applyEntityType(tx, ctx, "organization", target!, { entityType, fields, overwrite: false, specialize: true }, registry);
  await tx
    .update(organizations)
    // The version moves even when no identity key was added, so an edit based on the earlier values is refused.
    .set({
      address: target!.address ?? place.address ?? null,
      location: target!.location ?? place.location ?? null,
      ...typed,
      updatedAt: sql`now()`,
      version: sql`${organizations.version} + 1`,
    })
    .where(and(eq(organizations.tenantId, ctx.tenantId), eq(organizations.id, organizationId)));
  await mapRolesOfNewType(tx, ctx, target!, typed.entityType, registry);
}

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

/**
 * Fill an organization's missing identity keys from a merged candidate, as the automatic merge does.
 * Existing keys are kept. A key that another organization in the tenant already holds is a conflict.
 */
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

// ---------------------------------------------------------------- people

export type PersonRow = typeof people.$inferSelect;

/** Name columns for a person row: the name as found and its matching keys. */
export function personNames(fullName: string) {
  return { fullName, normalizedName: normalizePersonName(fullName), matchKey: personMatchKey(fullName) };
}

/**
 * Insert a person without looking for an existing one. Discovery uses `writePerson`, which does. The one
 * comparison made here is with people who were erased: a name that may be theirs is refused.
 */
export async function createPerson(
  db: Database,
  ctx: TenantContext,
  input: { organizationId?: string; fields: unknown },
): Promise<PersonRow> {
  requireTenant(ctx, "createPerson");
  const fields = parseFields(ctx, input.fields, ["fullName"]);
  // One spelling of the id: the erased-person markers are hashes over it, and Postgres reads other spellings as the same row.
  const organizationId = input.organizationId === undefined ? null : canonicalId(input.organizationId, "organizationId");
  if (organizationId) await getOrganization(db, ctx, organizationId);
  const markerKey = await verifiedErasureKey(db);
  return db.transaction(async (tx) => {
    await lockPeople(tx, ctx.tenantId);
    // This write compares the person with nobody and has no question to ask, so a name that may be an erased
    // person's is refused, whoever asks. `writePerson` takes the same candidate and puts it to an operator.
    if (await namedLikeErased(tx, ctx, markerKey, fieldValue(fields, "fullName")!, organizationId)) {
      throw new ValidationError([
        { path: "fields.fullName", message: "Someone of this name was erased here. Use writePerson, which asks an operator whether this is the same person" },
      ]);
    }
    const [row] = await tx
      .insert(people)
      .values({
        tenantId: ctx.tenantId,
        organizationId,
        ...personNames(fieldValue(fields, "fullName")!),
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

export type ContactPointInput = z.input<typeof contactPointInputSchema>;

/** Validate a contact point and read the key that identifies its destination. */
export function parseContactPoint(input: ContactPointInput, path = "") {
  const parsed = contactPointInputSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error, path));
  const value = parsed.data;
  const normalizedValue = normalizeContactValue(value.channel, value.value, { region: value.region });
  // Values like "unknown" for a phone would all collapse to one key and share consent history.
  if (!normalizedValue || !/[\p{L}\p{N}]/u.test(normalizedValue)) {
    const hint =
      value.channel === "phone" && !value.region && !value.value.trim().startsWith("+")
        ? "; give a country code or a region"
        : "";
    throw new ValidationError([
      { path: [path, "value"].filter(Boolean).join("."), message: `That is not a usable ${value.channel} value${hint}` },
    ]);
  }
  return { ...value, normalizedValue };
}

/**
 * An address only one person reads. A phone, a postal address, or a mailbox a team shares ("office@") proves
 * nothing on its own, since colleagues share those.
 */
export const isOwnAddress = (point: { channel: string; normalizedValue: string }) =>
  point.channel === "social" || (point.channel === "email" && !isSharedMailbox(point.normalizedValue));

/** The field a person's sources name an address under when the address is stored on an organization, not on them. */
export const LISTED_ADDRESS = "listedAddress";
export const listedAddress = (point: { channel: string; normalizedValue: string }) => `${point.channel}:${point.normalizedValue}`;

/**
 * Record a contact point. The same value on the same channel resolves to the existing point and
 * adds this source's provenance; how it was obtained and what it permits are kept from the first write.
 * A value whose person was erased is returned as it stands, with nothing stored about the new source.
 */
export async function writeContactPoint(
  db: Database,
  ctx: TenantContext,
  input: ContactPointInput,
): Promise<{ contactPoint: ContactPointRow; created: boolean }> {
  requireTenant(ctx, "writeContactPoint");
  const value = parseContactPoint(input);
  if (value.organizationId) await getOrganization(db, ctx, value.organizationId);
  if (value.personId) await getPerson(db, ctx, value.personId);
  return db.transaction((tx) => insertContactPoint(tx, ctx, value));
}

/** The write itself, for callers that already hold a transaction and have checked the owner. */
export async function insertContactPoint(
  tx: Transaction,
  ctx: TenantContext,
  value: ReturnType<typeof parseContactPoint>,
): Promise<{ contactPoint: ContactPointRow; created: boolean }> {
  const inserted = await tx
    .insert(contactPoints)
    .values({
      tenantId: ctx.tenantId,
      organizationId: value.organizationId ?? null,
      personId: value.personId ?? null,
      channel: value.channel,
      value: value.value,
      normalizedValue: value.normalizedValue,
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
            eq(contactPoints.normalizedValue, value.normalizedValue),
          ),
        )
        // Held until the provenance row is in, so an erasure cannot run between the two.
        .for("share");
  if (row!.erasedAt) return { contactPoint: row!, created: false };
  await insertProvenance(tx, ctx, "contact_point", row!.id, [{ field: "value", value: value.value, provenance: value.provenance }]);
  // An address only one person reads may have been stored on the organization first, from a contact page. It
  // stays the organization's, since a small business lists one mailbox on every staff card, and the person's
  // own sources say they were listed with it. Their erasure takes it when nobody else was (`erasePerson`).
  if (value.personId && !row!.personId && isOwnAddress(value)) {
    // The person's row is held while this is written. Their erasure takes that row first, so it either waits
    // and removes this with the rest of their sources, or has finished, and then nothing is written about them.
    const [person] = await tx
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.tenantId, ctx.tenantId), eq(people.id, value.personId)))
      .for("key share");
    if (person) {
      await insertProvenance(tx, ctx, "person", person.id, [{ field: LISTED_ADDRESS, value: listedAddress(value), provenance: value.provenance }]);
    }
  }
  await recordEvent(tx, ctx, {
    type: created ? "contact_point.created" : "contact_point.resourced",
    subjectType: "contact_point",
    subjectId: row!.id,
    payload: { channel: value.channel, obtainedVia: value.obtainedVia },
  });
  return { contactPoint: row!, created };
}

export const deliverabilityCheckSchema = z
  .object({
    status: z.enum(deliverabilityStatuses).exclude(["unverified"]),
    checkedAt: z.date(),
    /** What produced the answer, such as a verification vendor or `gateway` for a bounce. */
    verifier: z.string().min(1).max(100),
  })
  .strict();

/** Record a deliverability check or a bounce. Consent and suppression are separate and unchanged. */
export async function recordDeliverability(
  db: Database,
  ctx: TenantContext,
  contactPointId: string,
  input: z.input<typeof deliverabilityCheckSchema>,
): Promise<ContactPointRow> {
  requireTenant(ctx, "recordDeliverability");
  const parsed = deliverabilityCheckSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  refuseFutureTime(parsed.data.checkedAt, "checkedAt");
  await getContactPoint(db, ctx, contactPointId);
  return db.transaction((tx) => applyDeliverability(tx, ctx, contactPointId, parsed.data));
}

export async function applyDeliverability(
  tx: Transaction,
  ctx: TenantContext,
  contactPointId: string,
  check: z.output<typeof deliverabilityCheckSchema>,
): Promise<ContactPointRow> {
  const where = and(eq(contactPoints.tenantId, ctx.tenantId), eq(contactPoints.id, contactPointId));
  const [current] = await tx.select().from(contactPoints).where(where).for("update");
  // An erased address keeps only its channel and value, so a late check or bounce records nothing on it.
  if (current!.erasedAt) return current!;
  const before = { status: current!.deliverability, checkedAt: current!.deliverabilityCheckedAt };
  const next = nextDeliverability(before, check);
  if (next === before) return current!;
  const [row] = await tx
    .update(contactPoints)
    .set({
      deliverability: next.status,
      deliverabilityCheckedAt: next.checkedAt,
      deliverabilityVerifier: check.verifier,
      version: sql`${contactPoints.version} + 1`,
    })
    .where(where)
    .returning();
  await recordEvent(tx, ctx, {
    type: "contact_point.verified",
    subjectType: "contact_point",
    subjectId: contactPointId,
    payload: { from: before.status, to: next.status, verifier: check.verifier },
  });
  return row!;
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
  input: {
    audienceSpecId: string;
    organizationId?: string;
    personId?: string;
    nextAction?: string;
    entityType?: string;
    /** Sourced fields named `attributes.<key>`, for a lead with an entity type. */
    fields?: unknown;
  },
  registry: EntityTypeRegistry = entityTypeRegistry,
): Promise<LeadRow> {
  requireTenant(ctx, "createLead");
  const fields = input.fields === undefined ? [] : parseFields(ctx, input.fields, []);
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
    const typed = await applyEntityType(tx, ctx, "lead", UNTYPED, { entityType: input.entityType, fields, overwrite: true }, registry);
    const [row] = await tx
      .insert(leads)
      .values({
        ...typed,
        tenantId: ctx.tenantId,
        audienceSpecId: input.audienceSpecId,
        organizationId: input.organizationId ?? null,
        personId: input.personId ?? null,
        nextAction: input.nextAction ?? null,
        createdBy: createdBy(ctx),
      })
      .returning();
    if (fields.length > 0) await insertProvenance(tx, ctx, "lead", row!.id, fields);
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
