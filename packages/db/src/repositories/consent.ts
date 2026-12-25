import {
  canContact,
  consentRecordInputSchema,
  suppressionReasons,
  toFieldErrors,
  type ConsentBasis,
  type ConsentRecordInput,
  type ContactChannel,
  type ContactDecision,
  type ContactPurpose,
  type ConsentState,
  type SuppressionReason,
} from "@marketing-agents/core";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Database, Queryable, Transaction } from "../client";
import { refuseFutureTime } from "../clock";
import { ValidationError } from "../errors";
import { consentRecords, contactPoints, suppressions } from "../schema";
import { createdBy, requireTenant, type TenantContext } from "../tenant-context";
import { applyDeliverability, getContactPoint } from "./entities";
import { recordEvent } from "./events";

/**
 * The consent and suppression ledger (REQ-004). Insert-only: there is no update or delete function,
 * and database triggers reject UPDATE, DELETE, and TRUNCATE. A correction is a new record.
 */

/** What an erased record's evidence holds, the same value `erase_person` writes. */
const ERASED_EVIDENCE = { erased: true };

/**
 * Whether the contact point was erased on request, read under a lock that an erasure waits for. A decision to
 * stop contacting an erased address is still recorded, but without the caller's evidence: erasure blanks the
 * evidence stored so far, and nothing personal may be added after it.
 */
async function erasedUnderLock(tx: Transaction, ctx: TenantContext, contactPointId: string, lock: "share" | "update" = "share"): Promise<boolean> {
  const [point] = await tx
    .select({ erasedAt: contactPoints.erasedAt })
    .from(contactPoints)
    .where(and(eq(contactPoints.tenantId, ctx.tenantId), eq(contactPoints.id, contactPointId)))
    .for(lock);
  return Boolean(point?.erasedAt);
}

export async function recordConsent(
  db: Database,
  ctx: TenantContext,
  contactPointId: string,
  input: ConsentRecordInput,
): Promise<string> {
  requireTenant(ctx, "recordConsent");
  const parsed = consentRecordInputSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  // A grant lets messages go out. An agent may record that someone opted out, never that they opted in:
  // that comes from an operator or from the service that received the consent.
  if (parsed.data.action === "grant" && ctx.actor.kind === "agent") {
    throw new ValidationError([{ path: "action", message: "An agent cannot record a grant of consent" }]);
  }
  refuseFutureTime(parsed.data.effectiveAt, "effectiveAt");
  const point = await getContactPoint(db, ctx, contactPointId);
  if (point.channel !== parsed.data.channel) {
    throw new ValidationError([{ path: "channel", message: `This contact point is on ${point.channel}` }]);
  }
  return db.transaction(async (tx) => {
    const erased = await erasedUnderLock(tx, ctx, contactPointId);
    if (erased && parsed.data.action === "grant") {
      throw new ValidationError([{ path: "action", message: "This address was erased on request, so no consent can be recorded for it" }]);
    }
    const [row] = await tx
      .insert(consentRecords)
      .values({
        tenantId: ctx.tenantId,
        contactPointId,
        action: parsed.data.action,
        basis: parsed.data.basis ?? null,
        purpose: parsed.data.purpose,
        channel: parsed.data.channel,
        jurisdiction: parsed.data.jurisdiction,
        evidence: erased ? ERASED_EVIDENCE : parsed.data.evidence,
        effectiveAt: parsed.data.effectiveAt,
        expiresAt: parsed.data.expiresAt ?? null,
        recordedBy: createdBy(ctx),
      })
      .returning({ id: consentRecords.id });
    await recordEvent(tx, ctx, {
      type: parsed.data.action === "grant" ? "consent.granted" : "consent.revoked",
      subjectType: "contact_point",
      subjectId: contactPointId,
      payload: { basis: parsed.data.basis ?? null, purpose: parsed.data.purpose, channel: parsed.data.channel },
    });
    return row!.id;
  });
}

export const suppressionInputSchema = z
  .object({
    reason: z.enum(suppressionReasons),
    evidence: z.record(z.unknown()).refine((value) => Object.keys(value).length > 0, "Evidence is required"),
    effectiveAt: z.date(),
  })
  .strict();

export async function recordSuppression(
  db: Database,
  ctx: TenantContext,
  contactPointId: string,
  input: z.input<typeof suppressionInputSchema>,
): Promise<string> {
  requireTenant(ctx, "recordSuppression");
  const parsed = suppressionInputSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  refuseFutureTime(parsed.data.effectiveAt, "effectiveAt");
  const point = await getContactPoint(db, ctx, contactPointId);
  return db.transaction(async (tx) => {
    // A bounce goes on to update the row, so the stronger lock is taken at once: two bounces cannot deadlock.
    const erased = await erasedUnderLock(tx, ctx, contactPointId, "update");
    const [row] = await tx
      .insert(suppressions)
      .values({
        tenantId: ctx.tenantId,
        contactPointId,
        channel: point.channel,
        reason: parsed.data.reason,
        evidence: erased ? ERASED_EVIDENCE : parsed.data.evidence,
        effectiveAt: parsed.data.effectiveAt,
        recordedBy: createdBy(ctx),
      })
      .returning({ id: suppressions.id });
    if (parsed.data.reason === "bounce") {
      await applyDeliverability(tx, ctx, contactPointId, { status: "bounced", checkedAt: parsed.data.effectiveAt, verifier: "bounce" });
    }
    await recordEvent(tx, ctx, {
      type: "contact_point.suppressed",
      subjectType: "contact_point",
      subjectId: contactPointId,
      payload: { reason: parsed.data.reason },
    });
    return row!.id;
  });
}

export async function loadConsentState(db: Queryable, ctx: TenantContext, contactPointId: string): Promise<ConsentState> {
  requireTenant(ctx, "loadConsentState");
  const point = await getContactPoint(db, ctx, contactPointId);
  const scope = (table: typeof consentRecords | typeof suppressions) =>
    and(eq(table.tenantId, ctx.tenantId), eq(table.contactPointId, contactPointId));
  const [consents, suppressed] = await Promise.all([
    db.select().from(consentRecords).where(scope(consentRecords)).orderBy(asc(consentRecords.sequence)),
    db.select().from(suppressions).where(scope(suppressions)).orderBy(asc(suppressions.recordedAt)),
  ]);
  return {
    contactPoint: { channel: point.channel, permittedUses: point.permittedUses as ContactPurpose[] },
    consents: consents.map((row) => ({
      action: row.action,
      basis: (row.basis as ConsentBasis | null) ?? null,
      purpose: row.purpose,
      channel: row.channel as ContactChannel,
      effectiveAt: row.effectiveAt,
      expiresAt: row.expiresAt,
      recordedAt: row.recordedAt,
      sequence: row.sequence,
    })),
    suppressions: suppressed.map((row) => ({
      channel: row.channel as ContactChannel,
      reason: row.reason as SuppressionReason,
      effectiveAt: row.effectiveAt,
      recordedAt: row.recordedAt,
    })),
  };
}

/** Load the ledger for one contact point and decide. The only consent check callers should use. */
export async function checkContact(
  db: Queryable,
  ctx: TenantContext,
  contactPointId: string,
  channel: ContactChannel,
  purpose: ContactPurpose,
  at: Date = new Date(),
): Promise<ContactDecision> {
  return canContact(await loadConsentState(db, ctx, contactPointId), channel, purpose, at);
}
