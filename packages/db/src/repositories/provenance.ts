import { sourcedFieldSchema, toFieldErrors, type SourcedField } from "@marketing-agents/core";
import { z } from "zod";
import type { Queryable } from "../client";
import { ValidationError } from "../errors";
import { fieldProvenance } from "../schema";
import { createdBy, type TenantContext } from "../tenant-context";

/** Shared by the entity repositories; not exported from the package. */

export type ProvenanceSubject = (typeof fieldProvenance.$inferSelect)["entityType"];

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

export function parseFields(ctx: TenantContext, fields: unknown, required: string[]): SourcedField[] {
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

export function fieldValue(fields: SourcedField[], name: string): string | undefined {
  const value = fields.filter((field) => field.field === name).at(-1)?.value;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export async function insertProvenance(
  tx: Queryable,
  ctx: TenantContext,
  entityType: ProvenanceSubject,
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

/** JSON columns hold dates as ISO strings; turn a stored provenance's timestamp back into a date before validation. */
export function reviveProvenance<T>(provenance: T): T {
  const retrievedAt = (provenance as { retrievedAt?: unknown } | undefined)?.retrievedAt;
  return typeof retrievedAt === "string" ? { ...provenance, retrievedAt: new Date(retrievedAt) } : provenance;
}

/** `reviveProvenance` for a stored list of sourced fields. */
export function reviveDates(fields: unknown): unknown {
  if (!Array.isArray(fields)) return fields;
  return fields.map((field: { provenance?: unknown }) => ({ ...field, provenance: reviveProvenance(field.provenance) }));
}
