import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Database, Queryable, Transaction } from "../client";
import { ValidationError, VersionConflictError } from "../errors";
import { costEntries, runs, tenants } from "../schema";
import { createdBy, refuse, requireTenant, type TenantContext } from "../tenant-context";
import { recordEvent } from "./events";
import { isToolStopped, openToolStop } from "./tool-stops";
import { toFieldErrors } from "@marketing-agents/core";

/**
 * Cost metering and caps (REQ-015). Money is numeric(12,4) in the database and integer
 * ten-thousandths of a dollar in code, so comparisons are exact.
 *
 * A billable call first reserves its estimated cost. The reservation checks the run cap, the
 * tenant's monthly cap, and for data vendors the platform-wide monthly cap, under locks taken in
 * a fixed order (platform, tenant, run), so concurrent calls cannot overspend. After the call,
 * `settleCost` records the difference between the actual and reserved amounts.
 *
 * The reservation is the most the call can cost, which the tool enforces with its provider. If a call
 * still costs more, that maximum was wrong: the overrun is recorded in full and the tool stops for
 * every tenant, so no further call can add to it.
 */

/** The platform-wide data-vendor cap decided on 2026-12-20: $100 a month across all tenants. */
export const DEFAULT_DATA_VENDOR_MONTHLY_CAP_USD = 100;

/** The monthly cap a tenant gets when none is given. An admin can change it. */
export const DEFAULT_TENANT_MONTHLY_CAP_USD = 100;

/** The most any one run may be allowed to spend, whatever its caller asks for. */
export const MAX_RUN_CAP_USD = 100;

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

/**
 * A charge in units, rounded up: an amount finer than a ten-thousandth of a dollar still counts
 * as at least one unit, so many tiny charges cannot add up to zero recorded spend. The ceiling is
 * taken on the number's shortest decimal form (what `String(amount)` prints), not on a float
 * product, so no amount above a unit boundary can round down.
 */
export function chargeUnits(amount: number): bigint {
  const units = decimalUnits(amount, "up");
  return amount > 0 && units === 0n ? 1n : units;
}

/** A cap in units, rounded down, so a cap finer than a ten-thousandth never allows more than asked. */
export function capUnits(amount: number): bigint {
  return decimalUnits(amount, "down");
}

/**
 * Dollars to units, rounded on the number's shortest decimal form (what `String(amount)` prints)
 * with integer math, so there is no float product to round the wrong way.
 */
function decimalUnits(amount: number, direction: "up" | "down"): bigint {
  if (!Number.isFinite(amount) || amount < 0) throw new Error(`Not a money amount: ${amount}`);
  if (amount === 0) return 0n;
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(String(amount));
  if (!match) throw new Error(`Not a money amount: ${amount}`);
  const fraction = match[2] ?? "";
  // amount = digits * 10^exponent, exactly.
  const digits = BigInt(match[1]! + fraction);
  const exponent = Number(match[3] ?? 0) - fraction.length + 4; // + 4 scales dollars to units
  if (exponent >= 0) return digits * 10n ** BigInt(exponent);
  const divisor = 10n ** BigInt(-exponent);
  const remainder = digits % divisor === 0n ? 0n : 1n;
  return digits / divisor + (direction === "up" ? remainder : 0n);
}

export function fromUnits(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  return `${negative ? "-" : ""}${abs / UNITS}.${(abs % UNITS).toString().padStart(4, "0")}`;
}

const usdSchema = z.number().nonnegative().finite();

/**
 * Which cost entries (`e`, with `r` the reservation an adjustment settles) count in the budget month
 * starting at `monthStart`. An adjustment that gives money back counts in its reservation's month, so
 * settling last month's call cannot free budget in this one. An overrun counts in the month it is
 * settled, because last month's total is never checked again and it would otherwise count nowhere.
 */
const inBudgetMonth = (monthStart: SQL) => sql`
  e.recorded_at >= ${monthStart}
  AND (coalesce(r.recorded_at, e.recorded_at) >= ${monthStart} OR e.amount_usd > 0)`;

/** This budget month's spend for the given filter. */
async function monthSpendUnits(db: Queryable, filter: SQL, at: string): Promise<bigint> {
  const result = await db.execute<{ total: string }>(sql`
    SELECT coalesce(sum(e.amount_usd), 0)::text AS total
    FROM cost_entries e
    LEFT JOIN cost_entries r ON r.tenant_id = e.tenant_id AND r.id = e.reservation_id
    WHERE ${filter} AND ${inBudgetMonth(sql`date_trunc('month', ${at}::timestamptz)`)}`);
  return toUnits(result.rows[0]!.total);
}

/** The tenant's cost lock. Reservations, call gates and kill-switch changes all take it. */
export async function lockTenantCosts(tx: Queryable, tenantId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`costs:tenant:${tenantId}`}))`);
}

export async function startRun(
  db: Database,
  ctx: TenantContext,
  input: { kind: string; agent: string; costCapUsd: number; workflowId?: string },
): Promise<RunRow> {
  requireTenant(ctx, "startRun");
  if (!usdSchema.safeParse(input.costCapUsd).success) {
    throw new ValidationError([{ path: "costCapUsd", message: "A cap is a non-negative amount" }]);
  }
  if (input.costCapUsd > MAX_RUN_CAP_USD) {
    throw new ValidationError([{ path: "costCapUsd", message: `A run may be capped at $${MAX_RUN_CAP_USD} at most` }]);
  }
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(runs)
      .values({
        tenantId: ctx.tenantId,
        kind: input.kind,
        agent: input.agent,
        costCapUsd: fromUnits(capUnits(input.costCapUsd)),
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
  await getRun(db, ctx, runId);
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

type RunEnd = "completed" | "capped" | "halted" | "failed";

/** End a run inside the caller's transaction, with its event. Returns nothing when the run had already ended that way or more firmly. */
async function endRun(tx: Transaction, ctx: TenantContext, runId: string, status: RunEnd, stopReason?: string): Promise<RunRow | undefined> {
  const [row] = await tx
    .update(runs)
    .set({ status, stopReason: stopReason ?? null, finishedAt: sql`now()` })
    // Any stop ends a running run. A halt or failure also supersedes a cap or completion, since
    // reserved calls may still be in flight there and must stop; nothing overwrites a halt or failure.
    .where(
      and(
        eq(runs.tenantId, ctx.tenantId),
        eq(runs.id, runId),
        status === "halted" || status === "failed"
          ? inArray(runs.status, ["running", "capped", "completed"])
          : eq(runs.status, "running"),
      ),
    )
    .returning();
  if (!row) return undefined;
  await recordEvent(tx, ctx, {
    type: `run.${status}`,
    runId,
    subjectType: "run",
    subjectId: runId,
    payload: { stopReason: stopReason ?? null },
  });
  return row;
}

export async function finishRun(
  db: Database,
  ctx: TenantContext,
  runId: string,
  status: RunEnd,
  stopReason?: string,
): Promise<RunRow> {
  requireTenant(ctx, "finishRun");
  await getRun(db, ctx, runId);
  return db.transaction(async (tx) => (await endRun(tx, ctx, runId, status, stopReason)) ?? getRun(tx, ctx, runId));
}

export const reservationInputSchema = z
  .object({
    runId: z
      .string()
      .uuid()
      .transform((id) => id.toLowerCase()),
    agent: z.string().min(1),
    category: z.enum(["model", "data_vendor", "send"]),
    /** The billable tool about to be called. */
    tool: z.string().min(1).max(200),
    /** The most this call can cost. */
    amountUsd: usdSchema,
    /** Unique per tenant. Retrying with the same key and details returns the first reservation. */
    idempotencyKey: z
      .string()
      .min(1)
      .max(200)
      .refine((key) => !key.endsWith(":settle"), "The suffix :settle is kept for settlements"),
    description: z.string().min(1).max(500),
  })
  .strict();

export type ReservationInput = z.input<typeof reservationInputSchema>;

/** Reasons a call may not start that have nothing to do with an amount. */
export type StopScope = "run_not_running" | "kill_switch" | "tool_stopped";
const STOP_SCOPES: readonly string[] = ["run_not_running", "kill_switch", "tool_stopped"] satisfies StopScope[];

export type ReservationResult =
  | { ok: true; reservationId: string; replayed: boolean }
  | {
      ok: false;
      scope: "run" | "tenant_month" | "platform_data_vendor_month" | StopScope;
      capUsd: string | null;
      spentUsd: string | null;
    };

/** Reserve the most one billable call can cost, or refuse with the cap or stop that prevents it. */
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
  const amount = chargeUnits(request.amountUsd);
  // Fixed in code on purpose: no caller can raise the platform-wide data-vendor cap.
  const vendorCap = toUnits(DEFAULT_DATA_VENDOR_MONTHLY_CAP_USD);

  return db.transaction(async (tx) => {
    // Fixed lock order (platform, tenant, run) so concurrent reservations queue instead of deadlocking.
    if (request.category === "data_vendor") {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('costs:platform:data_vendor'))`);
    }
    await lockTenantCosts(tx, ctx.tenantId);
    const [run] = await tx
      .select()
      .from(runs)
      .where(and(eq(runs.tenantId, ctx.tenantId), eq(runs.id, request.runId)))
      .for("update");
    // Budget time is read after every lock, the run row included, so a reservation that waited
    // across month-end is checked and recorded in the month it is granted.
    const clock = await tx.execute<{ at: string }>(sql`SELECT clock_timestamp()::text AS at`);
    const budgetAt = clock.rows[0]!.at;

    const [tenant] = await tx
      .select({ cap: tenants.monthlyCostCapUsd, killSwitch: tenants.killSwitch })
      .from(tenants)
      .where(eq(tenants.id, ctx.tenantId));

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
        type: STOP_SCOPES.includes(scope) ? "cost.refused" : "cost.cap_reached",
        runId: request.runId,
        subjectType: "run",
        subjectId: request.runId,
        payload: { ...result, requestedUsd: fromUnits(amount), category: request.category, tool: request.tool, agent: request.agent },
      });
      return result;
    };

    // The kill switch stops every billable call for the tenant, replays included, under the tenant lock.
    if (tenant?.killSwitch) return refuseAt("kill_switch", null, null);
    // A stopped run starts no new call, replays included. A call that already reached the provider
    // is past its reservation step, so it still records its output and settles.
    if (run!.status !== "running") return refuseAt("run_not_running", null, null);
    if (await isToolStopped(tx, request.tool)) return refuseAt("tool_stopped", null, null);

    const [existing] = await tx
      .select()
      .from(costEntries)
      .where(and(eq(costEntries.tenantId, ctx.tenantId), eq(costEntries.idempotencyKey, request.idempotencyKey)));
    if (existing) {
      // A replay must be the same request; a reused key for anything else would skip that budget check.
      const same =
        existing.entryType === "reservation" &&
        existing.runId === request.runId &&
        existing.agent === request.agent &&
        existing.category === request.category &&
        existing.tool === request.tool &&
        toUnits(existing.amountUsd) === amount;
      if (!same) {
        throw new VersionConflictError(`Idempotency key ${request.idempotencyKey} was already used for a different cost entry`);
      }
      return { ok: true, reservationId: existing.id, replayed: true };
    }

    const [runSpent] = await tx
      .select({ total: sql<string>`coalesce(sum(${costEntries.amountUsd}), 0)::text` })
      .from(costEntries)
      .where(and(eq(costEntries.tenantId, ctx.tenantId), eq(costEntries.runId, request.runId)));
    const runTotal = toUnits(runSpent!.total);
    const runCap = toUnits(run!.costCapUsd);
    if (runTotal + amount > runCap) return refuseAt("run", runCap, runTotal);

    const monthTotal = await monthSpendUnits(tx, sql`e.tenant_id = ${ctx.tenantId}`, budgetAt);
    const tenantCap = toUnits(tenant!.cap);
    if (monthTotal + amount > tenantCap) return refuseAt("tenant_month", tenantCap, monthTotal);

    if (request.category === "data_vendor") {
      // The one aggregate that spans tenants: a platform-wide sum, returning no tenant's records.
      const platformTotal = await monthSpendUnits(tx, sql`e.category = 'data_vendor'`, budgetAt);
      if (platformTotal + amount > vendorCap) return refuseAt("platform_data_vendor_month", vendorCap, platformTotal);
    }

    const [row] = await tx
      .insert(costEntries)
      .values({
        tenantId: ctx.tenantId,
        runId: request.runId,
        agent: request.agent,
        category: request.category,
        tool: request.tool,
        entryType: "reservation",
        amountUsd: fromUnits(amount),
        idempotencyKey: request.idempotencyKey,
        description: request.description,
        recordedAt: sql`${budgetAt}::timestamptz`,
      })
      .returning({ id: costEntries.id });
    await recordEvent(tx, ctx, {
      type: "cost.reserved",
      runId: request.runId,
      subjectType: "cost_entry",
      subjectId: row!.id,
      payload: { amountUsd: fromUnits(amount), category: request.category, tool: request.tool, agent: request.agent },
    });
    return { ok: true, reservationId: row!.id, replayed: false };
  });
}

export interface SettlementResult {
  /** How far the actual cost went past the reservation, or null when it stayed within it. */
  overrunUsd: string | null;
}

/**
 * Record the actual cost of a reserved call. Settling the same reservation twice is a no-op.
 * The provider has already charged, so an actual cost above the reservation is recorded in full,
 * with a `cost.overrun` event, and in the same transaction the tool is stopped for every tenant and the run
 * is halted, so no other workflow sharing the run can start a call between the overrun and the halt. The
 * metered workflow halts the run again afterwards, which then changes nothing.
 */
export async function settleCost(
  db: Database,
  ctx: TenantContext,
  reservationId: string,
  actualUsd: number,
): Promise<SettlementResult> {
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
  // A sum of prices carries binary noise (3 * 0.1 is 0.30000000000000004), which must not read as an overrun and
  // stop the tool for everyone. Twelve significant digits keep every real amount and drop the noise.
  const actual = chargeUnits(Number(actualUsd.toPrecision(12)));
  const difference = actual - toUnits(reservation.amountUsd);
  const overrunOf = (adjustment: bigint) => (adjustment > 0n ? fromUnits(adjustment) : null);
  return db.transaction(async (tx) => {
    // One adjustment per reservation (unique index), so a repeated settlement changes nothing.
    const inserted = await tx
      .insert(costEntries)
      .values({
        tenantId: ctx.tenantId,
        runId: reservation.runId,
        agent: reservation.agent,
        category: reservation.category,
        tool: reservation.tool,
        entryType: "adjustment",
        amountUsd: fromUnits(difference),
        reservationId,
        idempotencyKey: `${reservation.idempotencyKey}:settle`,
        description: `Settle ${reservation.description}`,
      })
      .onConflictDoNothing()
      .returning({ id: costEntries.id });
    if (inserted.length === 0) {
      // Already settled: report what was recorded then, not what this repeat call passed.
      const [settled] = await tx
        .select({ amountUsd: costEntries.amountUsd })
        .from(costEntries)
        .where(
          and(
            eq(costEntries.tenantId, ctx.tenantId),
            eq(costEntries.reservationId, reservationId),
            eq(costEntries.entryType, "adjustment"),
          ),
        );
      return { overrunUsd: overrunOf(toUnits(settled!.amountUsd)) };
    }
    const overrunUsd = overrunOf(difference);
    await recordEvent(tx, ctx, {
      type: "cost.settled",
      runId: reservation.runId ?? undefined,
      subjectType: "cost_entry",
      subjectId: reservationId,
      payload: { actualUsd: fromUnits(actual), adjustmentUsd: fromUnits(difference) },
    });
    if (overrunUsd) {
      await recordEvent(tx, ctx, {
        type: "cost.overrun",
        runId: reservation.runId ?? undefined,
        subjectType: "cost_entry",
        subjectId: reservationId,
        payload: { reservedUsd: reservation.amountUsd, actualUsd: fromUnits(actual), overrunUsd, tool: reservation.tool, agent: reservation.agent },
      });
      await openToolStop(tx, ctx, reservation.tool, "cost_overrun", reservation.runId ?? undefined);
      if (reservation.runId) await endRun(tx, ctx, reservation.runId, "halted", "cost_overrun");
    }
    return { overrunUsd };
  });
}

export async function runSpendUsd(db: Queryable, ctx: TenantContext, runId: string): Promise<string> {
  requireTenant(ctx, "runSpendUsd");
  await getRun(db, ctx, runId);
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${costEntries.amountUsd}), 0)::text` })
    .from(costEntries)
    .where(and(eq(costEntries.tenantId, ctx.tenantId), eq(costEntries.runId, runId)));
  return fromUnits(toUnits(row!.total));
}

/** This month's spend for the caller's tenant, by agent and category, for the console. */
export async function monthlyCostSummary(db: Queryable, ctx: TenantContext) {
  requireTenant(ctx, "monthlyCostSummary");
  // The same budget-month rule as the caps.
  const result = await db.execute<{ agent: string; category: string; totalUsd: string }>(sql`
    SELECT e.agent, e.category, sum(e.amount_usd)::numeric(12,4)::text AS "totalUsd"
    FROM cost_entries e
    LEFT JOIN cost_entries r ON r.tenant_id = e.tenant_id AND r.id = e.reservation_id
    WHERE e.tenant_id = ${ctx.tenantId}
      AND ${inBudgetMonth(sql`date_trunc('month', now())`)}
    GROUP BY e.agent, e.category
    ORDER BY e.agent, e.category`);
  return result.rows;
}

export type CallGate = { open: true } | { open: false; scope: StopScope };

/**
 * Whether a reserved call may still start. Checked right before the provider is called, under the
 * tenant cost lock, so a switch engaged, a run halted, or a tool stopped after the reservation (for
 * example while a worker was down) still stops the call.
 */
export async function callGate(db: Database, ctx: TenantContext, call: { runId: string; tool: string }): Promise<CallGate> {
  requireTenant(ctx, "callGate");
  return db.transaction(async (tx) => {
    await lockTenantCosts(tx, ctx.tenantId);
    const [tenant] = await tx.select({ killSwitch: tenants.killSwitch }).from(tenants).where(eq(tenants.id, ctx.tenantId));
    if (tenant?.killSwitch) return { open: false, scope: "kill_switch" };
    const [run] = await tx
      .select({ status: runs.status })
      .from(runs)
      .where(and(eq(runs.tenantId, ctx.tenantId), eq(runs.id, call.runId.toLowerCase())));
    // A halt or failure stops calls already reserved. A cap does not: those reservations fit
    // within the cap, and a completed shared run may still have reserved calls in flight.
    if (!run || run.status === "halted" || run.status === "failed") return { open: false, scope: "run_not_running" };
    if (await isToolStopped(tx, call.tool)) return { open: false, scope: "tool_stopped" };
    return { open: true };
  });
}
