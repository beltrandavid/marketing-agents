import {
  attributeErrors,
  checkAttributes,
  entityTypeRegistry,
  LayerError,
  missingAttributes,
  missingRoles,
  normalizeTitle,
  resolveTenantType,
  type EntityKind,
  type EntitySchema,
  type EntityTypeRegistry,
  type FieldError,
  type ResolvedEntityType,
  type SourcedField,
} from "@marketing-agents/core";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import type { Queryable, Transaction } from "../client";
import { canonicalId } from "../ids";
import { ValidationError } from "../errors";
import { contracts, contractVersions, employments, leads, organizations, people } from "../schema";
import { requireTenant, type TenantContext } from "../tenant-context";

/**
 * Tenant entity types (REQ-028). A tenant has at most one `entity_schema` contract per entity type,
 * found by tenant and entity type key (`contracts.lookup_key`). Its latest approved version is the
 * active one, and that version's pin decides which industry layer version applies. So a saved but
 * unapproved version changes nothing, and approving it is the upgrade.
 */

type VersionRow = typeof contractVersions.$inferSelect;

/**
 * Entity and audience writes take this lock shared and an entity type approval takes it exclusively,
 * so no write can be checked against a type that is being replaced.
 */
export async function lockEntityTypes(tx: Transaction, tenantId: string, mode: "shared" | "exclusive"): Promise<void> {
  const key = `entity-types:${tenantId}`;
  await tx.execute(
    mode === "shared"
      ? sql`SELECT pg_advisory_xact_lock_shared(hashtext(${key}))`
      : sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`,
  );
}

const resolvedByRegistry = new WeakMap<EntityTypeRegistry, Map<string, ResolvedEntityType>>();
const MAX_CACHED = 500;

/** Resolve one stored `entity_schema` version. Versions are immutable, so the result is cached by version. */
function resolveVersion(row: VersionRow, registry: EntityTypeRegistry): ResolvedEntityType {
  const cache = resolvedByRegistry.get(registry) ?? new Map<string, ResolvedEntityType>();
  resolvedByRegistry.set(registry, cache);
  const key = `${row.tenantId}:${row.contractId}:${row.version}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const type = resolveTenantType(registry, row.data as EntitySchema);
  if (cache.size >= MAX_CACHED) cache.clear();
  cache.set(key, type);
  return type;
}

async function schemaVersion(
  db: Queryable,
  tenantId: string,
  entityTypeKey: string,
  approvedOnly: boolean,
): Promise<VersionRow | undefined> {
  const conditions = [
    eq(contracts.tenantId, tenantId),
    eq(contracts.kind, "entity_schema"),
    eq(contracts.lookupKey, entityTypeKey),
  ];
  if (approvedOnly) conditions.push(isNotNull(contractVersions.approvedAt));
  const [row] = await db
    .select({ version: contractVersions })
    .from(contracts)
    .innerJoin(
      contractVersions,
      and(eq(contractVersions.tenantId, contracts.tenantId), eq(contractVersions.contractId, contracts.contractId)),
    )
    .where(and(...conditions))
    .orderBy(desc(contractVersions.version))
    .limit(1);
  return row?.version;
}

/** The tenant's active version of an entity type, or null when none has been approved. */
export async function getEntityType(
  db: Queryable,
  ctx: TenantContext,
  entityTypeKey: string,
  registry: EntityTypeRegistry = entityTypeRegistry,
): Promise<ResolvedEntityType | null> {
  requireTenant(ctx, "getEntityType");
  const row = await schemaVersion(db, ctx.tenantId, entityTypeKey, true);
  return row ? resolveVersion(row, registry) : null;
}

// ---------------------------------------------------------------- saving contracts

/** Checks an `entity_schema` needs beyond its own shape: its layers resolve, and it is the tenant's only one for the type. */
export async function checkEntitySchema(
  tx: Transaction,
  ctx: TenantContext,
  contractId: string,
  data: EntitySchema,
  registry: EntityTypeRegistry,
): Promise<void> {
  await lockEntityTypes(tx, ctx.tenantId, "exclusive");
  try {
    resolveTenantType(registry, data);
  } catch (error) {
    if (error instanceof LayerError) throw new ValidationError(error.fieldErrors);
    throw error;
  }
  const rows = await tx
    .select({ contractId: contracts.contractId, lookupKey: contracts.lookupKey })
    .from(contracts)
    .where(and(eq(contracts.tenantId, ctx.tenantId), eq(contracts.kind, "entity_schema")));
  const own = rows.find((row) => row.contractId === contractId);
  if (own && own.lookupKey !== data.entityType) {
    throw new ValidationError([{ path: "entityType", message: `This contract is for ${own.lookupKey}; create another one for ${data.entityType}` }]);
  }
  if (rows.some((row) => row.contractId !== contractId && row.lookupKey === data.entityType)) {
    throw new ValidationError([{ path: "entityType", message: `This tenant already has an entity type for ${data.entityType}; edit that one` }]);
  }
}

/**
 * An audience's roles must exist in its target type's taxonomy. Before the type is approved for the
 * first time its latest draft is used, so a set of contracts can be imported before any is approved.
 */
export async function checkAudienceRoles(
  tx: Transaction,
  ctx: TenantContext,
  data: Record<string, unknown>,
  registry: EntityTypeRegistry,
): Promise<void> {
  const roles = (data.roles as string[] | undefined) ?? [];
  const target = data.targetEntityType as string | undefined;
  if (!target) {
    if (roles.length === 0) return;
    throw new ValidationError([{ path: "targetEntityType", message: "Choose the entity type whose roles this audience targets" }]);
  }
  await lockEntityTypes(tx, ctx.tenantId, "shared");
  const row = (await schemaVersion(tx, ctx.tenantId, target, true)) ?? (await schemaVersion(tx, ctx.tenantId, target, false));
  if (!row) throw new ValidationError([{ path: "targetEntityType", message: `This tenant has no entity type for ${target} yet` }]);
  const missing = missingRoles(resolveVersion(row, registry), roles);
  if (missing.length > 0) {
    throw new ValidationError(
      missing.map((name) => ({ path: `roles.${roles.indexOf(name)}`, message: `${target} has no role named ${name}` })),
    );
  }
}

// ---------------------------------------------------------------- upgrades

export interface EntitySchemaPreview {
  entityType: string;
  contractId: string;
  version: number;
  /** The active version this one would replace, or null for the first approval. */
  from: { version: number; industryVersion: number } | null;
  to: { version: number; industryVersion: number };
  addedFields: string[];
  removedFields: string[];
  /** Stored records that would not fit the new version. `records` lists the first ones. */
  failing: { total: number; records: { entity: EntityKind; id: string; name: string; errors: FieldError[] }[] };
  /** Audiences that target a role the new version does not have. Any of these blocks the approval. */
  blockingAudiences: { contractId: string; version: number; name: string; missingRoles: string[] }[];
}

const MAX_LISTED = 100;

async function recordsOfType(db: Queryable, tenantId: string, type: ResolvedEntityType) {
  switch (type.entity) {
    case "organization":
      return db
        .select({ id: organizations.id, name: organizations.name, attributes: organizations.attributes })
        .from(organizations)
        .where(and(eq(organizations.tenantId, tenantId), eq(organizations.entityType, type.key)))
        .orderBy(organizations.name, organizations.id);
    case "person":
      return db
        .select({ id: people.id, name: people.fullName, attributes: people.attributes })
        .from(people)
        .where(and(eq(people.tenantId, tenantId), eq(people.entityType, type.key)))
        .orderBy(people.fullName, people.id);
    case "lead":
      return db
        .select({ id: leads.id, name: leads.stage, attributes: leads.attributes })
        .from(leads)
        .where(and(eq(leads.tenantId, tenantId), eq(leads.entityType, type.key)))
        .orderBy(leads.createdAt, leads.id);
  }
}

/** What approving a version of an `entity_schema` would change, computed from the records stored now. */
export async function previewEntitySchema(
  db: Queryable,
  ctx: TenantContext,
  contractId: string,
  version: number,
  registry: EntityTypeRegistry = entityTypeRegistry,
): Promise<EntitySchemaPreview> {
  requireTenant(ctx, "previewEntitySchema");
  contractId = canonicalId(contractId, "contractId");
  const [row] = await db
    .select()
    .from(contractVersions)
    .where(
      and(
        eq(contractVersions.tenantId, ctx.tenantId),
        eq(contractVersions.contractId, contractId),
        eq(contractVersions.version, version),
        eq(contractVersions.kind, "entity_schema"),
      ),
    );
  if (!row) throw new ValidationError([{ path: "contractId", message: "No entity type with this id and version in this tenant" }]);
  const data = row.data as EntitySchema;
  const next = resolveVersion(row, registry);
  const activeRow = await schemaVersion(db, ctx.tenantId, data.entityType, true);
  const active = activeRow ? resolveVersion(activeRow, registry) : null;

  const failing: EntitySchemaPreview["failing"] = { total: 0, records: [] };
  for (const record of await recordsOfType(db, ctx.tenantId, next)) {
    const errors = attributeErrors(next, record.attributes);
    if (errors.length === 0) continue;
    failing.total += 1;
    if (failing.records.length < MAX_LISTED) failing.records.push({ entity: next.entity, id: record.id, name: record.name, errors });
  }

  // An audience counts at its latest version and at its latest approved one, which runs still use.
  const audiences = await db.execute<{ contract_id: string; version: number; data: { name: string; roles?: string[] } }>(sql`
    SELECT v.contract_id, v.version, v.data
    FROM contract_versions v
    WHERE v.tenant_id = ${ctx.tenantId} AND v.kind = 'audience_spec' AND v.data->>'targetEntityType' = ${data.entityType}
      AND (
        v.version = (SELECT max(x.version) FROM contract_versions x WHERE x.tenant_id = v.tenant_id AND x.contract_id = v.contract_id)
        OR v.version = (SELECT max(x.version) FROM contract_versions x
                        WHERE x.tenant_id = v.tenant_id AND x.contract_id = v.contract_id AND x.approved_at IS NOT NULL))
    ORDER BY v.contract_id, v.version`);
  const blockingAudiences = audiences.rows.flatMap((audience) => {
    const missing = missingRoles(next, audience.data.roles ?? []);
    return missing.length > 0
      ? [{ contractId: audience.contract_id, version: audience.version, name: audience.data.name, missingRoles: missing }]
      : [];
  });

  const keys = (type: ResolvedEntityType | null) => new Set(type?.fields.map((field) => field.key));
  const before = keys(active);
  const after = keys(next);
  return {
    entityType: data.entityType,
    contractId,
    version,
    from: activeRow ? { version: activeRow.version, industryVersion: (activeRow.data as EntitySchema).industryVersion } : null,
    to: { version, industryVersion: data.industryVersion },
    addedFields: [...after].filter((key) => !before.has(key)),
    removedFields: [...before].filter((key) => !after.has(key)),
    failing,
    blockingAudiences,
  };
}

/**
 * The approval rules for an `entity_schema`, run inside the approval's transaction. A removed role that
 * an audience targets always blocks. Records that would not fit must have been shown to the operator:
 * `acknowledgedFailing` is the number they saw, and any other number now sends them back to the preview.
 */
export async function assertEntitySchemaApprovable(
  tx: Transaction,
  ctx: TenantContext,
  row: VersionRow,
  acknowledgedFailing: number,
  registry: EntityTypeRegistry,
): Promise<EntitySchemaPreview> {
  await lockEntityTypes(tx, ctx.tenantId, "exclusive");
  const preview = await previewEntitySchema(tx, ctx, row.contractId, row.version, registry);
  if (preview.blockingAudiences.length > 0) {
    throw new ValidationError(
      preview.blockingAudiences.map((audience) => ({
        path: "roles",
        message: `${audience.name} (version ${audience.version}) targets ${audience.missingRoles.join(", ")}, which this version removes; edit and approve that audience first`,
      })),
    );
  }
  // The count comes from the operator's screen, so it must be the count as it is now: a different number means
  // they approved a preview they did not see.
  if (preview.failing.total !== acknowledgedFailing) {
    throw new ValidationError([
      { path: "acknowledgedFailing", message: `${preview.failing.total} stored records would not fit this version; review them in the preview first` },
    ]);
  }
  await remapRoles(tx, ctx, resolveVersion(row, registry));
  return preview;
}

/** Re-read stored titles through a type's taxonomy, for every organization of that type or for one of them. */
export async function remapRoles(tx: Transaction, ctx: TenantContext, type: ResolvedEntityType, organizationId?: string): Promise<void> {
  if (type.entity !== "organization") return;
  const conditions = [eq(employments.tenantId, ctx.tenantId), eq(organizations.entityType, type.key)];
  if (organizationId) conditions.push(eq(organizations.id, organizationId));
  const titles = await tx
    .selectDistinct({ rawTitle: employments.rawTitle })
    .from(employments)
    .innerJoin(organizations, and(eq(organizations.tenantId, employments.tenantId), eq(organizations.id, employments.organizationId)))
    .where(and(...conditions));
  for (const { rawTitle } of titles) {
    const mapped = normalizeTitle(type, rawTitle);
    await tx.execute(sql`
      UPDATE employments e
      SET role = ${mapped.role}, function = ${mapped.function}, seniority = ${mapped.seniority},
          decision_role = ${mapped.decisionRole}, updated_at = now(), version = e.version + 1
      FROM organizations o
      WHERE o.tenant_id = e.tenant_id AND o.id = e.organization_id AND e.tenant_id = ${ctx.tenantId}
        AND o.entity_type = ${type.key} AND e.raw_title = ${rawTitle}
        ${organizationId ? sql`AND o.id = ${organizationId}` : sql``}
        AND (e.role, e.function, e.seniority, e.decision_role)
          IS DISTINCT FROM (${mapped.role}::text, ${mapped.function}::text, ${mapped.seniority}::text, ${mapped.decisionRole}::text)`);
  }
}

// ---------------------------------------------------------------- entity writes

const PREFIX = "attributes.";

/**
 * How another entity type stands to the one a record has, by the layers the tenant's active versions resolve to:
 * `more_specific` inherits from the stored type, `more_general` is one the stored type inherits from.
 */
export async function typeRelation(
  db: Queryable,
  ctx: TenantContext,
  storedKey: string,
  otherKey: string,
  registry: EntityTypeRegistry = entityTypeRegistry,
): Promise<"same" | "more_specific" | "more_general" | "unrelated"> {
  if (storedKey === otherKey) return "same";
  const inherits = (type: ResolvedEntityType | null, ancestor: string) => Boolean(type?.lineage.some((pin) => pin.slice(0, pin.lastIndexOf("@")) === ancestor));
  if (inherits(await getEntityType(db, ctx, otherKey, registry), storedKey)) return "more_specific";
  if (inherits(await getEntityType(db, ctx, storedKey, registry), otherKey)) return "more_general";
  return "unrelated";
}

export interface TypedState {
  entityType: string | null;
  attributes: Record<string, unknown>;
}

/**
 * The type and attributes an entity has after a write. Attribute values arrive as sourced fields named
 * `attributes.<key>`. A record that gets its type now must have every required field; one that already
 * has it is checked only on what is written, so records older than a new requirement stay editable.
 * With `overwrite` false (a merge) values already stored win, as they do for base fields.
 *
 * A record keeps its type, with two exceptions that follow the layers. A write under a type the stored one
 * inherits from (a business, for a stored venue) is the same record seen less precisely: the stored type stands,
 * and a merge applies only the values the stored type can hold (the others stay as provenance).
 * A write under a type that inherits from the stored one (a venue, for a stored business) moves the record to
 * it only with `specialize`, which an operator's decision sets, because it cannot be moved back; every stored
 * attribute is then checked against the new type as if the record were new.
 */
export async function applyEntityType(
  tx: Transaction,
  ctx: TenantContext,
  entity: EntityKind,
  current: TypedState,
  input: { entityType?: string | undefined; fields: SourcedField[]; overwrite: boolean; specialize?: boolean },
  registry: EntityTypeRegistry,
): Promise<TypedState> {
  let written = input.fields.filter((field) => field.field.startsWith(PREFIX));
  // Callers pass a whole row and spread the result over the columns they set, so "nothing changed" must hand
  // back the type and attributes only, never the row.
  const unchanged: TypedState = { entityType: current.entityType, attributes: current.attributes };
  let key = current.entityType ?? input.entityType;
  if (!key) {
    if (written.length === 0) return unchanged;
    throw new ValidationError([{ path: "entityType", message: `${written[0]!.field} needs an entity type` }]);
  }
  let moved = false;
  let lessPrecise = false;
  if (input.entityType && input.entityType !== key) {
    // Held from before the ancestry is read: an approval takes the lock exclusively, so the versions that say
    // how the two types stand are the ones the record is then checked against.
    await lockEntityTypes(tx, ctx.tenantId, "shared");
    const relation = await typeRelation(tx, ctx, key, input.entityType, registry);
    if (relation === "more_specific" && input.specialize) {
      key = input.entityType;
      moved = true;
    } else if (relation !== "more_general") {
      throw new ValidationError([{ path: "entityType", message: `This record is already a ${key}` }]);
    } else {
      lessPrecise = true;
    }
  }
  if (current.entityType && written.length === 0 && !moved && !lessPrecise) return unchanged;
  await lockEntityTypes(tx, ctx.tenantId, "shared");
  const type = await getEntityType(tx, ctx, key, registry);
  if (!type) throw new ValidationError([{ path: "entityType", message: `This tenant has no approved entity type for ${key}` }]);
  if (type.entity !== entity) throw new ValidationError([{ path: "entityType", message: `${key} describes a ${type.entity}, not a ${entity}` }]);

  if (lessPrecise) {
    // The write names the more general type, and a tenant that has not approved that type cannot write under
    // it, whether or not the write matches a stored record.
    const general = await getEntityType(tx, ctx, input.entityType!, registry);
    if (!general) throw new ValidationError([{ path: "entityType", message: `This tenant has no approved entity type for ${input.entityType}` }]);
    if (!input.overwrite) {
      // A sighting under the more general type was written for that type's fields. A value that type refuses is
      // still an error; a value the stored, more specific type has no place for is not applied, and stays as
      // provenance. A direct edit (`overwrite`) is checked against the stored type whole, as before.
      const one = (of: ResolvedEntityType, field: SourcedField) => checkAttributes(of, { [field.field.slice(PREFIX.length)]: field.value }).errors;
      const refused = written.flatMap((field) => one(general, field));
      if (refused.length > 0) throw new ValidationError(refused);
      written = written.filter((field) => one(type, field).length === 0);
    }
  }

  const { values, errors } = checkAttributes(type, Object.fromEntries(written.map((field) => [field.field.slice(PREFIX.length), field.value])));
  for (const field of written) {
    const definition = type.fields.find((candidate) => `${PREFIX}${candidate.key}` === field.field);
    if (definition?.evidenceRequired && field.provenance.origin === "operator") {
      errors.push({ path: field.field, message: "This field needs a cited source" });
    }
  }
  const attributes = input.overwrite ? { ...current.attributes, ...values } : { ...values, ...current.attributes };
  if (!current.entityType || moved) {
    const reported = new Set(errors.map((error) => error.path));
    // A record moved to a more specific type must fit it whole, what was stored before included.
    const fit = moved ? attributeErrors(type, attributes) : missingAttributes(type, attributes);
    errors.push(...fit.filter((error) => !reported.has(error.path)));
  }
  if (errors.length > 0) throw new ValidationError(errors);
  return { entityType: key, attributes };
}
