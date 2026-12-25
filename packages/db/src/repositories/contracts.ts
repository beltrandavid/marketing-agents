import {
  CONTRACT_SCHEMA_VERSION,
  ContractValidationError,
  contractKinds,
  contractReferences,
  MAX_CONTRACT_VERSION,
  entityTypeRegistry,
  exportContract as serializeContract,
  importContract as parseContractExport,
  parseContractData,
  type ContractKind,
  type EntitySchema,
  type EntityTypeRegistry,
  type FieldError,
} from "@marketing-agents/core";
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Database, Queryable, Transaction } from "../client";
import { canonicalId } from "../ids";
import { ValidationError, VersionConflictError } from "../errors";
import { contracts, contractVersions } from "../schema";
import { createdBy, refuse, requireOperatorActor, requireTenant, type TenantContext } from "../tenant-context";
import { assertEntitySchemaApprovable, checkAudienceRoles, checkEntitySchema } from "./entity-types";
import { recordEvent } from "./events";

export type ContractVersionRow = typeof contractVersions.$inferSelect;

export interface SaveContractInput {
  kind: ContractKind;
  /** Omit to create a new contract; give it to save a new version of an existing one. */
  contractId?: string;
  /** The version the edit was based on. A save based on a stale version is refused. */
  expectedVersion?: number;
  data: unknown;
}

function asValidationError(error: unknown): never {
  if (error instanceof ContractValidationError) throw new ValidationError(error.fieldErrors);
  throw error;
}

async function latestVersion(db: Queryable, tenantId: string, contractId: string): Promise<ContractVersionRow | undefined> {
  const [row] = await db
    .select()
    .from(contractVersions)
    .where(and(eq(contractVersions.tenantId, tenantId), eq(contractVersions.contractId, contractId)))
    .orderBy(desc(contractVersions.version))
    .limit(1);
  return row;
}

/** Every reference must name an existing contract of the right kind in the same tenant. */
async function checkReferences(db: Queryable, tenantId: string, kind: ContractKind, data: Record<string, unknown>) {
  const references = contractReferences(kind, data);
  if (references.length === 0) return;
  const rows = await db
    .selectDistinct({ contractId: contractVersions.contractId, kind: contractVersions.kind })
    .from(contractVersions)
    .where(
      and(
        eq(contractVersions.tenantId, tenantId),
        inArray(
          contractVersions.contractId,
          references.map((reference) => reference.id.toLowerCase()),
        ),
      ),
    );
  const found = new Map(rows.map((row) => [row.contractId, row.kind]));
  const errors: FieldError[] = references
    .filter((reference) => found.get(reference.id.toLowerCase()) !== reference.kind)
    .map((reference) => ({ path: reference.path, message: `No ${reference.kind.replace("_", " ")} with this id in this tenant` }));
  if (errors.length > 0) throw new ValidationError(errors);
}

/** Checks a contract needs against the tenant's other contracts, and the lookup key it is stored under. */
async function checkAgainstTenant(
  tx: Transaction,
  ctx: TenantContext,
  kind: ContractKind,
  contractId: string,
  data: Record<string, unknown>,
  registry: EntityTypeRegistry,
): Promise<{ lookupKey: string | null }> {
  await checkReferences(tx, ctx.tenantId, kind, data);
  if (kind === "audience_spec") await checkAudienceRoles(tx, ctx, data, registry);
  if (kind !== "entity_schema") return { lookupKey: null };
  const schema = data as EntitySchema;
  await checkEntitySchema(tx, ctx, contractId, schema, registry);
  return { lookupKey: schema.entityType };
}

/** Validate and save a new version of a contract. The stored version is unchanged on any failure. */
export async function saveContract(
  db: Database,
  ctx: TenantContext,
  input: SaveContractInput,
  registry: EntityTypeRegistry = entityTypeRegistry,
): Promise<ContractVersionRow> {
  requireTenant(ctx, "saveContract");
  input = { ...input, contractId: input.contractId === undefined ? undefined : canonicalId(input.contractId, "contractId") };
  if (!contractKinds.includes(input.kind)) throw new ValidationError([{ path: "kind", message: "Unknown contract kind" }]);
  let data: Record<string, unknown>;
  try {
    data = parseContractData(input.kind, input.data) as Record<string, unknown>;
  } catch (error) {
    asValidationError(error);
  }
  if (input.contractId) {
    const current = await latestVersion(db, ctx.tenantId, input.contractId);
    if (!current) return refuse(db, ctx, "contract", input.contractId, "saveContract");
  }
  return db.transaction(async (tx) => {
    const contractId = input.contractId ?? randomUUID();
    // Serialize saves of one contract so two editors cannot both write the same next version.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`contract:${ctx.tenantId}:${contractId}`}))`);
    const current = input.contractId ? await latestVersion(tx, ctx.tenantId, contractId) : undefined;
    if (current && current.kind !== input.kind) {
      throw new ValidationError([{ path: "kind", message: `This contract is a ${current.kind}` }]);
    }
    if (current && current.version >= MAX_CONTRACT_VERSION) {
      throw new VersionConflictError(`Contract ${contractId} has reached the highest version number`);
    }
    if (input.expectedVersion !== undefined && (current?.version ?? 0) !== input.expectedVersion) {
      throw new VersionConflictError(
        `Contract ${contractId} is at version ${current?.version ?? 0}, not ${input.expectedVersion}; reload and edit again`,
      );
    }
    const { lookupKey } = await checkAgainstTenant(tx, ctx, input.kind, contractId, data, registry);
    await tx.insert(contracts).values({ tenantId: ctx.tenantId, contractId, kind: input.kind, lookupKey }).onConflictDoNothing();
    const [row] = await tx
      .insert(contractVersions)
      .values({
        tenantId: ctx.tenantId,
        contractId,
        kind: input.kind,
        version: (current?.version ?? 0) + 1,
        schemaVersion: CONTRACT_SCHEMA_VERSION,
        data,
        createdBy: createdBy(ctx),
      })
      .returning();
    await recordEvent(tx, ctx, {
      type: "contract.saved",
      subjectType: input.kind,
      subjectId: contractId,
      payload: { version: row!.version },
    });
    return row!;
  });
}

/** The latest version, or a given version, of a contract in the caller's tenant. */
export async function getContract(
  db: Queryable,
  ctx: TenantContext,
  contractId: string,
  version?: number,
): Promise<ContractVersionRow> {
  requireTenant(ctx, "getContract");
  contractId = canonicalId(contractId, "contractId");
  const conditions = [eq(contractVersions.tenantId, ctx.tenantId), eq(contractVersions.contractId, contractId)];
  if (version !== undefined) conditions.push(eq(contractVersions.version, version));
  const [row] = await db
    .select()
    .from(contractVersions)
    .where(and(...conditions))
    .orderBy(desc(contractVersions.version))
    .limit(1);
  return row ?? refuse(db, ctx, "contract", contractId, "getContract");
}

/** The latest version of every contract in the caller's tenant, optionally of one kind. */
export async function listContracts(db: Queryable, ctx: TenantContext, kind?: ContractKind): Promise<ContractVersionRow[]> {
  requireTenant(ctx, "listContracts");
  const conditions = [eq(contractVersions.tenantId, ctx.tenantId)];
  if (kind) conditions.push(eq(contractVersions.kind, kind));
  return db
    .selectDistinctOn([contractVersions.contractId])
    .from(contractVersions)
    .where(and(...conditions))
    .orderBy(contractVersions.contractId, desc(contractVersions.version));
}

/**
 * Approve the latest version of a contract. Approving an older version is refused, and so is an approval
 * by anyone but an operator: an approved contract is what lets agents start paid work. Approving an
 * `entity_schema` makes it active; `acknowledgedFailing` is the number of records the operator saw that
 * would not fit it (see previewEntitySchema).
 */
export async function approveContract(
  db: Database,
  ctx: TenantContext,
  contractId: string,
  version: number,
  options: { acknowledgedFailing?: number; registry?: EntityTypeRegistry } = {},
): Promise<ContractVersionRow> {
  requireTenant(ctx, "approveContract");
  requireOperatorActor(ctx, "approve a contract");
  contractId = canonicalId(contractId, "contractId");
  if (!(await latestVersion(db, ctx.tenantId, contractId))) return refuse(db, ctx, "contract", contractId, "approveContract");
  return db.transaction(async (tx) => {
    // The same lock as saveContract, so a save cannot slip in between the version check and the approval.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`contract:${ctx.tenantId}:${contractId}`}))`);
    const current = (await latestVersion(tx, ctx.tenantId, contractId))!;
    if (current.version !== version) {
      throw new VersionConflictError(`Only the latest version (${current.version}) can be approved`);
    }
    if (current.approvedAt) return current;
    const upgrade =
      current.kind === "entity_schema"
        ? await assertEntitySchemaApprovable(tx, ctx, current, options.acknowledgedFailing ?? 0, options.registry ?? entityTypeRegistry)
        : null;
    const [row] = await tx
      .update(contractVersions)
      .set({ approvedBy: createdBy(ctx), approvedAt: sql`now()` })
      .where(
        and(
          eq(contractVersions.tenantId, ctx.tenantId),
          eq(contractVersions.contractId, contractId),
          eq(contractVersions.version, version),
        ),
      )
      .returning();
    await recordEvent(tx, ctx, {
      type: "contract.approved",
      subjectType: row!.kind,
      subjectId: contractId,
      payload: { version },
    });
    if (upgrade) {
      await recordEvent(tx, ctx, {
        type: "entity_schema.activated",
        subjectType: row!.kind,
        subjectId: contractId,
        payload: { entityType: upgrade.entityType, from: upgrade.from, to: upgrade.to, failingRecords: upgrade.failing.total },
      });
    }
    return row!;
  });
}

/** Canonical JSON for one contract version: the same bytes every time for the same version. */
export async function exportContract(db: Queryable, ctx: TenantContext, contractId: string, version?: number): Promise<string> {
  const row = await getContract(db, ctx, contractId, version);
  return serializeContract({
    kind: row.kind,
    id: row.contractId,
    version: row.version,
    schemaVersion: row.schemaVersion as typeof CONTRACT_SCHEMA_VERSION,
    data: row.data as Record<string, unknown>,
  });
}

/**
 * Import an exported contract into the caller's tenant under its own id and version, so exporting
 * it again yields the same bytes. Importing an identical version again is a no-op; a different
 * body under an existing version is refused.
 */
export async function importContract(
  db: Database,
  ctx: TenantContext,
  json: string,
  registry: EntityTypeRegistry = entityTypeRegistry,
): Promise<ContractVersionRow> {
  requireTenant(ctx, "importContract");
  let envelope;
  try {
    envelope = parseContractExport(json);
  } catch (error) {
    asValidationError(error);
  }
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`contract:${ctx.tenantId}:${envelope.id}`}))`);
    const [existing] = await tx
      .select()
      .from(contractVersions)
      .where(
        and(
          eq(contractVersions.tenantId, ctx.tenantId),
          eq(contractVersions.contractId, envelope.id),
          eq(contractVersions.version, envelope.version),
        ),
      );
    if (existing) {
      const same = serializeContract({ ...envelope }) === serializeContract({
        kind: existing.kind,
        id: existing.contractId,
        version: existing.version,
        schemaVersion: existing.schemaVersion as typeof CONTRACT_SCHEMA_VERSION,
        data: existing.data as Record<string, unknown>,
      });
      if (same) return existing;
      throw new VersionConflictError(`Version ${envelope.version} of contract ${envelope.id} already exists with other content`);
    }
    const latest = await latestVersion(tx, ctx.tenantId, envelope.id);
    if (latest && latest.kind !== envelope.kind) {
      throw new ValidationError([{ path: "kind", message: `This contract is a ${latest.kind}` }]);
    }
    if (latest && latest.version > envelope.version) {
      throw new VersionConflictError(`Contract ${envelope.id} is already at version ${latest.version}`);
    }
    const { lookupKey } = await checkAgainstTenant(tx, ctx, envelope.kind, envelope.id, envelope.data, registry);
    await tx
      .insert(contracts)
      .values({ tenantId: ctx.tenantId, contractId: envelope.id, kind: envelope.kind, lookupKey })
      .onConflictDoNothing();
    const [row] = await tx
      .insert(contractVersions)
      .values({
        tenantId: ctx.tenantId,
        contractId: envelope.id,
        kind: envelope.kind,
        version: envelope.version,
        schemaVersion: envelope.schemaVersion,
        data: envelope.data,
        createdBy: createdBy(ctx),
      })
      .returning();
    await recordEvent(tx, ctx, {
      type: "contract.imported",
      subjectType: envelope.kind,
      subjectId: envelope.id,
      payload: { version: envelope.version },
    });
    return row!;
  });
}
