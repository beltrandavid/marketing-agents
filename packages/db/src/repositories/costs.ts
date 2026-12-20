import { and, desc, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database, Queryable } from "../client";
import { ValidationError, VersionConflictError } from "../errors";
import { costEntries, runs, tenants } from "../schema";
import { createdBy, refuse, requireTenant, type TenantContext } from "../tenant-context";
import { recordEvent } from "./events";
import { toFieldErrors } from "@marketing-agents/core";

/**
 * Cost metering and caps (REQ-015). Money is numeric(12,4) in the database and integer
 * ten-thousandths of a dollar in code, so comparisons are exact.
 *
 * A billable call first reserves its estimated cost. The reservation checks the run cap, the
 * tenant's monthly cap, and for data vendors the platform-wide monthly cap, under locks taken in
 * a fixed order (platform, tenant, run), so concurrent calls cannot overspend. After the call,
 * `settleCost` records the difference between the actual and reserved amounts.
 */

/** The platform-wide data-vendor cap decided on 2026-12-20: $100 a month across all tenants. */
export const DEFAULT_DATA_VENDOR_MONTHLY_CAP_USD = 100;

export type RunRow = typeof runs.$inferSelect;
export type CostCategory = "model" | "data_vendor" | "send";

const UNITS = 10_000n;

export function toUnits(amount: string | number): bigint {
  const text = typeof amount === "number" ? amount.toFixed(4) : amount;
  const match = /^(-)?(\d+)(?:\.(\d{1,4}))?\d*$/.exec(text.trim());
  if (!match) throw new Error(`Not a money amount: ${text}`);
  const units = BigInt(match[2]!) * UNITS + BigInt((match[3] ?? "").padEnd(4, "0"));
  return match[1] ? -units : units;
}

export function fromUnits(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  return `${negative ? "-" : ""}${abs / UNITS}.${(abs % UNITS).toString().padStart(4, "0")}`;
}

const usdSchema = z.number().nonnegative().finite();

export async function startRun(
  db: Database,
  ctx: TenantContext,
  input: { kind: string; agent: string; costCapUsd: number; workflowId?: string },
): Promise<RunRow> {
  requireTenant(ctx, "startRun");
  if (!usdSchema.safeParse(input.costCapUsd).success) {
    throw new ValidationError([{ path: "costCapUsd", message: "A cap is a non-negative amount" }]);
  }
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(runs)
      .values({
        tenantId: ctx.tenantId,
        kind: input.kind,
        agent: input.agent,
        costCapUsd: input.costCapUsd.toFixed(4),
        workflowId: input.workflowId ?? null,
        createdBy: createdBy(ctx),
      })
      .returning();
    await recordEvent(tx, ctx, {
      type: "run.started",
      runId: row!.id,
      subjectType: "run",
      subjectId: row!.id,
      payload: { kind: input.kind, agent: input.agent, costCapUsd: row!.costCapUsd },
    });
    return row!;
  });
}

export async function getRun(db: Queryable, ctx: TenantContext, runId: string): Promise<RunRow> {
  requireTenant(ctx, "getRun");
  const [row] = await db
    .select()
    .from(runs)
    .where(and(eq(runs.tenantId, ctx.tenantId), eq(runs.id, runId)));
  return row ?? refuse(db, ctx, "run", runId, "getRun");
}

export async function listRuns(db: Queryable, ctx: TenantContext, limit = 50): Promise<RunRow[]> {
  requireTenant(ctx, "listRuns");
  return db
    .select()
    .from(runs)
    .where(eq(runs.tenantId, ctx.tenantId))
    .orderBy(desc(runs.startedAt))
    .limit(Math.min(limit, 200));
}

/**
 * Save one partial result on a run, so a stop at a cap keeps what was found. Results are keyed by
 * `callId` (the call's idempotency key, which names its workflow and position): saving the same
 * call again (a retried step) leaves the first copy, while calls from other workflows sharing the
 * run are all kept.
 */
export async function appendRunResult(
  db: Queryable,
  ctx: TenantContext,
  runId: string,
  result: { callId: string; index: number; output: unknown },
): Promise<void> {
  requireTenant(ctx, "appendRunResult");
  if (!result.callId) throw new ValidationError([{ path: "callId", message: "A result needs the call's id" }]);
  await db
    .update(runs)
    .set({ partialResults: sql`${runs.partialResults} || ${JSON.stringify([result])}::jsonb` })
    .where(
      and(
        eq(runs.tenantId, ctx.tenantId),
        eq(runs.id, runId),
        sql`NOT (${runs.partialResults} @> ${JSON.stringify([{ callId: result.callId }])}::jsonb)`,
      ),
    );
}

export async function finishRun(
  db: Database,
  ctx: TenantContext,
  runId: string,
  status: "completed" | "capped" | "halted" | "failed",
  stopReason?: string,
): Promise<RunRow> {
  requireTenant(ctx, "finishRun");
  await getRun(db, ctx, runId);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(runs)
      .set({ status, stopReason: stopReason ?? null, finishedAt: sql`now()` })
      .where(and(eq(runs.tenantId, ctx.tenantId), eq(runs.id, runId), eq(runs.status, "running")))
      .returning();
    if (!row) return getRun(tx, ctx, runId);
    await recordEvent(tx, ctx, {
      type: `run.${status}`,
      runId,
      subjectType: "run",
      subjectId: runId,
      payload: { stopReason: stopReason ?? null },
    });
    return row;
  });
}

export const reservationInputSchema = z
  .object({
    runId: z.string().uuid(),
    agent: z.string().min(1),
    category: z.enum(["model", "data_vendor", "send"]),
    amountUsd: usdSchema,
    /** Unique per tenant. Retrying with the same key returns the first reservation. */
    idempotencyKey: z.string().min(1).max(200),
    description: z.string().min(1).max(500),
  })
  .strict();

export type ReservationInput = z.input<typeof reservationInputSchema>;

export type ReservationResult =
  | { ok: true; reservationId: string; replayed: boolean }
  | {
      ok: false;
      scope: "run" | "tenant_month" | "platform_data_vendor_month" | "run_not_running";
      capUsd: string | null;
      spentUsd: string | null;
    };

const monthStart = sql`date_trunc('month', now())`;

/** Reserve the estimated cost of one billable call, or refuse with the cap that stops it. */
export async function reserveCost(
  db: Database,
  ctx: TenantContext,
  input: ReservationInput,
): Promise<ReservationResult> {
  requireTenant(ctx, "reserveCost");
  const parsed = reservationInputSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const request = parsed.data;
  await getRun(db, ctx, request.runId);
  const amount = toUnits(request.amountUsd);
  // Fixed in code on purpose: no caller can raise the platform-wide data-vendor cap.
  const vendorCap = toUnits(DEFAULT_DATA_VENDOR_MONTHLY_CAP_USD);

  return db.transaction(async (tx) => {
    // Fixed lock order (platform, tenant, run) so concurrent reservations queue instead of deadlocking.
    if (request.category === "data_vendor") {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('costs:platform:data_vendor'))`);
    }
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`costs:tenant:${ctx.tenantId}`}))`);
    const [run] = await tx
      .select()
      .from(runs)
      .where(and(eq(runs.tenantId, ctx.tenantId), eq(runs.id, request.runId)))
      .for("update");

    const [existing] = await tx
      .select({ id: costEntries.id })
      .from(costEntries)
      .where(and(eq(costEntries.tenantId, ctx.tenantId), eq(costEntries.idempotencyKey, request.idempotencyKey)));
    if (existing) return { ok: true, reservationId: existing.id, replayed: true };

    const refuseAt = async (
      scope: Exclude<ReservationResult, { ok: true }>["scope"],
      cap: bigint | null,
      spent: bigint | null,
    ): Promise<ReservationResult> => {
      const result = {
        ok: false as const,
        scope,
        capUsd: cap === null ? null : fromUnits(cap),
        spentUsd: spent === null ? null : fromUnits(spent),
      };
      await recordEvent(tx, ctx, {
        type: scope === "run_not_running" ? "cost.refused" : "cost.cap_reached",
        runId: request.runId,
        subjectType: "run",
        subjectId: request.runId,
        payload: { ...result, requestedUsd: fromUnits(amount), category: request.category, agent: request.agent },
      });
      return result;
    };

    if (run!.status !== "running") return refuseAt("run_not_running", null, null);

    const [runSpent] = await tx
      .select({ total: sql<string>`coalesce(sum(${costEntries.amountUsd}), 0)::text` })
      .from(costEntries)
      .where(and(eq(costEntries.tenantId, ctx.tenantId), eq(costEntries.runId, request.runId)));
    const runTotal = toUnits(runSpent!.total);
    const runCap = toUnits(run!.costCapUsd);
    if (runTotal + amount > runCap) return refuseAt("run", runCap, runTotal);

    const [tenant] = await tx
      .select({ cap: tenants.monthlyCostCapUsd })
      .from(tenants)
      .where(eq(tenants.id, ctx.tenantId));
    if (tenant?.cap !== null && tenant?.cap !== undefined) {
      const [month] = await tx
        .select({ total: sql<string>`coalesce(sum(${costEntries.amountUsd}), 0)::text` })
        .from(costEntries)
        .where(and(eq(costEntries.tenantId, ctx.tenantId), gte(costEntries.recordedAt, monthStart)));
      const monthTotal = toUnits(month!.total);
      const tenantCap = toUnits(tenant.cap);
      if (monthTotal + amount > tenantCap) return refuseAt("tenant_month", tenantCap, monthTotal);
    }

    if (request.category === "data_vendor") {
      // The one aggregate that spans tenants: a platform-wide sum, returning no tenant's records.
      const [platform] = await tx
        .select({ total: sql<string>`coalesce(sum(${costEntries.amountUsd}), 0)::text` })
        .from(costEntries)
        .where(and(eq(costEntries.category, "data_vendor"), gte(costEntries.recordedAt, monthStart)));
      const platformTotal = toUnits(platform!.total);
      if (platformTotal + amount > vendorCap) return refuseAt("platform_data_vendor_month", vendorCap, platformTotal);
    }

    const [row] = await tx
      .insert(costEntries)
      .values({
        tenantId: ctx.tenantId,
        runId: request.runId,
        agent: request.agent,
        category: request.category,
        entryType: "reservation",
        amountUsd: fromUnits(amount),
        idempotencyKey: request.idempotencyKey,
        description: request.description,
      })
      .returning({ id: costEntries.id });
    await recordEvent(tx, ctx, {
      type: "cost.reserved",
      runId: request.runId,
      subjectType: "cost_entry",
      subjectId: row!.id,
      payload: { amountUsd: fromUnits(amount), category: request.category, agent: request.agent },
    });
    return { ok: true, reservationId: row!.id, replayed: false };
  });
}

/** Record the actual cost of a reserved call. Settling the same reservation twice is a no-op. */
export async function settleCost(db: Database, ctx: TenantContext, reservationId: string, actualUsd: number): Promise<void> {
  requireTenant(ctx, "settleCost");
  if (!usdSchema.safeParse(actualUsd).success) {
    throw new ValidationError([{ path: "actualUsd", message: "An actual cost is a non-negative amount" }]);
  }
  const [reservation] = await db
    .select()
    .from(costEntries)
    .where(and(eq(costEntries.tenantId, ctx.tenantId), eq(costEntries.id, reservationId)));
  if (!reservation) return refuse(db, ctx, "cost_entry", reservationId, "settleCost");
  if (reservation.entryType !== "reservation") throw new VersionConflictError("Only a reservation can be settled");
  const difference = toUnits(actualUsd) - toUnits(reservation.amountUsd);
  await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(costEntries)
      .values({
        tenantId: ctx.tenantId,
        runId: reservation.runId,
        agent: reservation.agent,
        category: reservation.category,
        entryType: "adjustment",
        amountUsd: fromUnits(difference),
        reservationId,
        idempotencyKey: `${reservation.idempotencyKey}:settle`,
        description: `Settle ${reservation.description}`,
      })
      .onConflictDoNothing()
      .returning({ id: costEntries.id });
    if (inserted.length === 0) return;
    await recordEvent(tx, ctx, {
      type: "cost.settled",
      runId: reservation.runId ?? undefined,
      subjectType: "cost_entry",
      subjectId: reservationId,
      payload: { actualUsd: fromUnits(toUnits(actualUsd)), adjustmentUsd: fromUnits(difference) },
    });
  });
}

export async function runSpendUsd(db: Queryable, ctx: TenantContext, runId: string): Promise<string> {
  requireTenant(ctx, "runSpendUsd");
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${costEntries.amountUsd}), 0)::text` })
    .from(costEntries)
    .where(and(eq(costEntries.tenantId, ctx.tenantId), eq(costEntries.runId, runId)));
  return fromUnits(toUnits(row!.total));
}

/** This month's spend for the caller's tenant, by agent and category, for the console. */
export async function monthlyCostSummary(db: Queryable, ctx: TenantContext) {
  requireTenant(ctx, "monthlyCostSummary");
  return db
    .select({
      agent: costEntries.agent,
      category: costEntries.category,
      totalUsd: sql<string>`sum(${costEntries.amountUsd})::numeric(12,4)::text`,
    })
    .from(costEntries)
    .where(and(eq(costEntries.tenantId, ctx.tenantId), gte(costEntries.recordedAt, monthStart)))
    .groupBy(costEntries.agent, costEntries.category)
    .orderBy(costEntries.agent, costEntries.category);
}
