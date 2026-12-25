import { actorSchema, actorLabel, type Actor } from "@marketing-agents/core";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Database, Queryable, Transaction } from "../client";
import { OperatorRequiredError } from "../errors";
import { canonicalId } from "../ids";
import { events, runs, runToolFailures, toolStops } from "../schema";
import { refuse, requireTenant, tenantContext, type TenantContext } from "../tenant-context";
import { recordEvent } from "./events";

/**
 * Two ways a billable tool stops being called (REQ-015). A platform-wide stop opens when a call costs
 * more than the tool's stated maximum, because the caps are only as good as that maximum. The circuit
 * breaker counts consecutive failures in one run, across every workflow sharing it.
 */

export type ToolStopRow = typeof toolStops.$inferSelect;

export async function isToolStopped(db: Queryable, tool: string): Promise<boolean> {
  const rows = await db
    .select({ id: toolStops.id })
    .from(toolStops)
    .where(and(eq(toolStops.tool, tool), isNull(toolStops.clearedAt)));
  return rows.length > 0;
}

/** Stop a tool for every tenant, inside the transaction that recorded why. A tool already stopped stays as it is. */
export async function openToolStop(tx: Transaction, ctx: TenantContext, tool: string, reason: string, runId?: string): Promise<void> {
  const opened = await tx
    .insert(toolStops)
    .values({ tool, reason, openedByTenantId: ctx.tenantId })
    .onConflictDoNothing()
    .returning({ id: toolStops.id });
  if (opened.length === 0) return;
  await recordEvent(tx, ctx, { type: "tool.stopped", runId, subjectType: "tool", subjectId: tool, payload: { reason } });
}

/** Tools stopped for the whole platform now, oldest first. Agency-wide, so it takes no tenant. */
export async function listToolStops(db: Queryable): Promise<ToolStopRow[]> {
  return db.select().from(toolStops).where(isNull(toolStops.clearedAt)).orderBy(asc(toolStops.openedAt));
}

/**
 * Let a stopped tool run again, once its maximum cost is corrected. The console allows only admins to do this.
 * `stopId` names the stop the admin was shown: a form left open since an earlier stop then clears nothing,
 * where the tool's name alone would clear a newer stop nobody has looked at.
 */
export async function clearToolStop(db: Database, actor: Actor, tool: string, options: { stopId?: string } = {}): Promise<boolean> {
  const who = actorSchema.parse(actor);
  if (who.kind !== "operator") throw new OperatorRequiredError("let a stopped tool run again");
  const stopId = options.stopId === undefined ? undefined : canonicalId(options.stopId, "stopId");
  return db.transaction(async (tx) => {
    const [cleared] = await tx
      .update(toolStops)
      .set({ clearedBy: actorLabel(who), clearedAt: sql`now()` })
      .where(and(eq(toolStops.tool, tool), isNull(toolStops.clearedAt), stopId ? eq(toolStops.id, stopId) : undefined))
      .returning();
    if (!cleared) return false;
    await recordEvent(tx, tenantContext(cleared.openedByTenantId, who), {
      type: "tool.resumed",
      subjectType: "tool",
      subjectId: tool,
      payload: { reason: cleared.reason },
    });
    return true;
  });
}

/**
 * Record how one call ended and return the tool's consecutive failures in this run. Workflows that
 * share the run share the count, and any success starts it again. Recording the same call twice (a
 * retried step) changes nothing.
 */
export async function recordToolOutcome(
  db: Database,
  ctx: TenantContext,
  input: { runId: string; tool: string; callId: string; index: number; error?: string },
): Promise<{ consecutiveFailures: number }> {
  requireTenant(ctx, "recordToolOutcome");
  const failed = input.error !== undefined;
  // Another tenant's run, or none: refused and recorded before the write, not left to the foreign key.
  const [run] = await db.select({ id: runs.id }).from(runs).where(and(eq(runs.tenantId, ctx.tenantId), eq(runs.id, input.runId)));
  if (!run) return refuse(db, ctx, "run", input.runId, "recordToolOutcome");
  return db.transaction(async (tx) => {
    const key = and(eq(runToolFailures.tenantId, ctx.tenantId), eq(runToolFailures.runId, input.runId), eq(runToolFailures.tool, input.tool));
    await tx.insert(runToolFailures).values({ tenantId: ctx.tenantId, runId: input.runId, tool: input.tool }).onConflictDoNothing();
    const [counter] = await tx.select().from(runToolFailures).where(key).for("update");
    const earlier = await tx
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.tenantId, ctx.tenantId),
          eq(events.runId, input.runId),
          inArray(events.type, ["tool.succeeded", "tool.failed"]),
          sql`${events.payload}->>'callId' = ${input.callId}`,
        ),
      )
      .limit(1);
    // The same call recorded again gets the count its first recording produced. The shared counter may have
    // moved since (another workflow of the run succeeded), and the caller must still halt if it did then.
    if (earlier.length > 0) {
      const first = (earlier[0]!.payload as { consecutiveFailures?: unknown }).consecutiveFailures;
      return { consecutiveFailures: typeof first === "number" ? first : counter!.consecutive };
    }
    const consecutiveFailures = failed ? counter!.consecutive + 1 : 0;
    await recordEvent(tx, ctx, {
      type: failed ? "tool.failed" : "tool.succeeded",
      runId: input.runId,
      payload: { tool: input.tool, callId: input.callId, index: input.index, consecutiveFailures, ...(failed ? { error: input.error } : {}) },
    });
    await tx.update(runToolFailures).set({ consecutive: consecutiveFailures, updatedAt: sql`now()` }).where(key);
    return { consecutiveFailures };
  });
}
