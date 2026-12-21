import { eventInputSchema, type EventInput } from "@marketing-agents/core";
import { and, desc, eq, type SQL } from "drizzle-orm";
import type { Queryable } from "../client";
import { ValidationError } from "../errors";
import { contracts, events } from "../schema";
import { requireTenant, type TenantContext } from "../tenant-context";
import { toFieldErrors } from "@marketing-agents/core";

/**
 * Append an event. Call it inside the same transaction as the action it records, so a failed
 * event write fails the action (REQ-005). There is no update or delete function.
 */
export async function recordEvent(db: Queryable, ctx: TenantContext, input: EventInput): Promise<string> {
  requireTenant(ctx, "recordEvent");
  const parsed = eventInputSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const event = parsed.data;
  if (event.campaignId) {
    // The foreign key keeps the link inside the tenant; only a campaign contract may be named.
    const [campaign] = await db
      .select({ kind: contracts.kind })
      .from(contracts)
      .where(and(eq(contracts.tenantId, ctx.tenantId), eq(contracts.contractId, event.campaignId)));
    if (campaign?.kind !== "campaign") {
      throw new ValidationError([{ path: "campaignId", message: "No campaign with this id in this tenant" }]);
    }
  }
  const [row] = await db
    .insert(events)
    .values({
      tenantId: ctx.tenantId,
      type: event.type,
      actorKind: ctx.actor.kind,
      actorId: ctx.actor.id,
      actorVersion: ctx.actor.version ?? null,
      subjectType: event.subjectType ?? null,
      subjectId: event.subjectId ?? null,
      campaignId: event.campaignId ?? null,
      runId: event.runId ?? null,
      payload: event.payload,
      ...(event.occurredAt ? { occurredAt: event.occurredAt } : {}),
    })
    .returning({ id: events.id });
  return row!.id;
}

export interface EventFilter {
  type?: string;
  runId?: string;
  subjectId?: string;
  limit?: number;
}

export async function listEvents(db: Queryable, ctx: TenantContext, filter: EventFilter = {}) {
  requireTenant(ctx, "listEvents");
  const conditions: SQL[] = [eq(events.tenantId, ctx.tenantId)];
  if (filter.type) conditions.push(eq(events.type, filter.type));
  if (filter.runId) conditions.push(eq(events.runId, filter.runId));
  if (filter.subjectId) conditions.push(eq(events.subjectId, filter.subjectId));
  return db
    .select()
    .from(events)
    .where(and(...conditions))
    .orderBy(desc(events.recordedAt), desc(events.id))
    .limit(Math.min(filter.limit ?? 100, 500));
}
