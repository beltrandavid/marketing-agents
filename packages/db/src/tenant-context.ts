import { actorLabel, actorSchema, type Actor } from "@marketing-agents/core";
import { z } from "zod";
import type { Queryable } from "./client";
import { AccessRefusedError, OperatorRequiredError, TenantRequiredError } from "./errors";
import { events } from "./schema";

/**
 * Who is acting, and for which one tenant. Every tenant-owned repository function takes one,
 * and every query it runs filters by `tenantId`.
 */
export interface TenantContext {
  readonly tenantId: string;
  readonly actor: Actor;
}

// Only the canonical lowercase spelling is accepted, so tenant lock keys and comparisons see one
// spelling per tenant. tenantContext() lowercases; a hand-built context with uppercase is refused.
const tenantIdSchema = z
  .string()
  .uuid()
  .refine((id) => id === id.toLowerCase());

export function tenantContext(tenantId: string, actor: Actor): TenantContext {
  return Object.freeze({ tenantId: tenantId.toLowerCase(), actor: actorSchema.parse(actor) });
}

/** Refuse a call that has no valid tenant before it touches the database, and log the refusal. */
export function requireTenant(ctx: TenantContext | null | undefined, operation: string): TenantContext {
  if (!ctx || !tenantIdSchema.safeParse(ctx.tenantId).success) {
    // No tenant means there is no tenant event log to write to; record it in the process log.
    console.warn(JSON.stringify({ level: "warn", msg: "access.refused", reason: "tenant_required", operation }));
    throw new TenantRequiredError();
  }
  return ctx;
}

export function createdBy(ctx: TenantContext): string {
  return actorLabel(ctx.actor);
}

/** Refuse an action that only a person may take. */
export function requireOperatorActor(ctx: TenantContext, action: string): void {
  if (ctx.actor.kind !== "operator") throw new OperatorRequiredError(action);
}

/**
 * Record that a caller asked for a record outside its tenant (or one that does not exist), then throw.
 * The event is written in the caller's own tenant. Repository functions check access before they
 * open a write transaction, so the event commits on its own and survives the refusal. A caller that
 * wraps these reads in its own transaction rolls the event back with it; do not do that where the
 * audit record matters.
 */
export async function refuse(
  db: Queryable,
  ctx: TenantContext,
  subjectType: string,
  subjectId: string,
  operation: string,
): Promise<never> {
  await db.insert(events).values({
    tenantId: ctx.tenantId,
    type: "access.refused",
    actorKind: ctx.actor.kind,
    actorId: ctx.actor.id,
    actorVersion: ctx.actor.version ?? null,
    subjectType,
    subjectId,
    payload: { operation, reason: "not_in_tenant" },
  });
  throw new AccessRefusedError(subjectType, subjectId);
}
