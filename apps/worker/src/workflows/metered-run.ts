import { DBOS } from "@dbos-inc/dbos-sdk";
import type { Actor } from "@marketing-agents/core";
import {
  appendRunResult,
  callGate,
  finishRun,
  getRun,
  recordEvent,
  reserveCost,
  settleCost,
  schema,
  tenantContext,
} from "@marketing-agents/db";
import { and, eq, sql } from "drizzle-orm";
import { billableTool } from "../costs/billable-tools";
import { workerDatabase } from "../runtime";

const { events } = schema;

/**
 * A durable loop over billable tool calls for one run, with cost caps and a circuit breaker
 * (REQ-015). Every call reserves its estimated cost first; when a cap refuses, the run stops as
 * `capped` and keeps the results gathered so far. After `breakerThreshold` consecutive failures
 * the run stops as `halted`. Each step is checkpointed by DBOS, so a restarted worker resumes the
 * loop instead of repeating finished calls.
 */

export interface MeteredRunInput {
  tenantId: string;
  actor: Actor;
  runId: string;
  agent: string;
  tool: string;
  inputs: unknown[];
  breakerThreshold?: number;
}

export type MeteredRunResult =
  | { status: "completed"; calls: number }
  | { status: "capped"; calls: number; scope: string }
  | { status: "halted"; calls: number; reason: "circuit_open" | "cost_overrun" }
  | { status: "failed"; calls: number; error: string };

type CallOutcome =
  | { ok: true; output: unknown; costUsd: number }
  | { ok: false; error: string }
  /** Not called: the kill switch was engaged or the run stopped after the reservation. */
  | { ok: false; stopped: "kill_switch" | "run_not_running"; mayHaveCharged: boolean };

/** Retry a short database action inside a step, for brief connection drops. */
async function withRetries<T>(action: () => Promise<T>, attempts = 5): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await action();
    } catch (error) {
      if (attempt >= attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200 * 2 ** attempt));
    }
  }
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 500);
}

/**
 * Whether an earlier attempt of this call already reached the provider. DBOS re-runs a step whose
 * result was not checkpointed (a worker crash mid-call), so a marker written before the call
 * tells the retry that the provider may already have charged.
 */
async function markCallStarted(
  ctx: ReturnType<typeof tenantContext>,
  runId: string,
  callId: string,
): Promise<boolean> {
  return !(await recordEventOnce(ctx, runId, "tool.called", callId, {}));
}

/**
 * Write a run event once per call: a retried step that already wrote it (its acknowledgement was
 * lost) does not add a second copy. Returns whether this attempt wrote it.
 */
async function recordEventOnce(
  ctx: ReturnType<typeof tenantContext>,
  runId: string,
  type: string,
  callId: string,
  payload: Record<string, unknown>,
): Promise<boolean> {
  const { db } = workerDatabase();
  const earlier = await db
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.tenantId, ctx.tenantId),
        eq(events.runId, runId),
        eq(events.type, type),
        sql`${events.payload}->>'callId' = ${callId}`,
      ),
    )
    .limit(1);
  if (earlier.length > 0) return false;
  await recordEvent(db, ctx, { type, runId, payload: { ...payload, callId } });
  return true;
}

/** Step options for finishing a run: finishRun is idempotent, so database errors are retried. */
const finishStep = (name: string) => ({ name, retriesAllowed: true, maxAttempts: 10, intervalSeconds: 2, backoffRate: 2 });

async function meteredRunWorkflow(
  input: MeteredRunInput,
): Promise<MeteredRunResult> {
  const ctx = tenantContext(input.tenantId, input.actor);
  const threshold = input.breakerThreshold ?? 3;
  const workflowId = DBOS.workflowID!;
  let calls = 0;
  try {
    return await runCalls();
  } catch (error) {
    // A step that still fails after its retries (for example the database is down): mark the run
    // failed so the console does not show it running forever. Results saved so far are kept.
    const message = errorText(error);
    await DBOS.runStep(
      () =>
        finishRun(
          workerDatabase().db,
          ctx,
          input.runId,
          "failed",
          message.slice(0, 200),
        ),
      {
        name: "finish-failed",
        retriesAllowed: true,
        maxAttempts: 10,
        intervalSeconds: 2,
        backoffRate: 2,
      },
    );
    return { status: "failed", calls, error: message };
  }

  async function runCalls(): Promise<MeteredRunResult> {
    // Resolved inside the failure handler, so an unknown tool marks the run failed.
    const tool = billableTool(input.tool);
    let consecutiveFailures = 0;

    for (const [index, toolInput] of input.inputs.entries()) {
      const idempotencyKey = `${workflowId}:${index}`;
      const reservation = await DBOS.runStep(
        () =>
          reserveCost(workerDatabase().db, ctx, {
            runId: input.runId,
            agent: input.agent,
            category: tool.category,
            amountUsd: tool.estimateUsd,
            idempotencyKey,
            description: `${tool.name} call ${index}`,
          }),
        // Safe to retry: the same idempotency key replays the first reservation.
        { name: `reserve-${index}`, retriesAllowed: true, maxAttempts: 5, intervalSeconds: 1, backoffRate: 2 },
      );
      if (!reservation.ok) {
        await DBOS.runStep(
          () =>
            finishRun(
              workerDatabase().db,
              ctx,
              input.runId,
              "capped",
              reservation.scope,
            ),
          finishStep("finish-capped"),
        );
        return { status: "capped", calls, scope: reservation.scope };
      }

      // The call step is not retried by DBOS, since a retry could pay the provider twice. Its short
      // database actions retry in place; a tool error is returned as a value, not thrown.
      const outcome: CallOutcome = await DBOS.runStep(
        async (): Promise<CallOutcome> => {
          const retried = await withRetries(() =>
            markCallStarted(ctx, input.runId, idempotencyKey),
          );
          if (retried && !tool.providerDeduplicates) {
            // The provider may have charged already and would not recognise the key; calling again
            // could pay twice outside the reservation. Count it as a failure and keep the reservation.
            return {
              ok: false,
              error:
                "An earlier attempt of this call may have been charged; not retried",
            };
          }
          // Checked again right before the provider: the switch may have been engaged, or the run
          // stopped, since the reservation (for example while this worker was down).
          const gate = await withRetries(() =>
            callGate(workerDatabase().db, ctx, input.runId),
          );
          if (!gate.open) {
            return { ok: false, stopped: gate.scope, mayHaveCharged: retried };
          }
          try {
            const { output, costUsd } = await tool.call(toolInput, {
              idempotencyKey,
            });
            return { ok: true, output, costUsd };
          } catch (error) {
            return { ok: false, error: errorText(error) };
          }
        },
        { name: `call-${index}` },
      );

      // Recording is a separate, retried step: a database error is never counted as a tool failure,
      // and a retry cannot add the same call's result twice.
      const overrunUsd = await DBOS.runStep(
        async (): Promise<string | null> => {
          if (outcome.ok) {
            const settled = await settleCost(
              workerDatabase().db,
              ctx,
              reservation.reservationId,
              outcome.costUsd,
            );
            await appendRunResult(workerDatabase().db, ctx, input.runId, {
              callId: idempotencyKey,
              index,
              output: outcome.output,
            });
            return settled.overrunUsd;
          } else if ("stopped" in outcome) {
            // Never called, so nothing was spent: release the reservation. An earlier attempt that
            // may have reached the provider keeps its reservation as spent.
            if (!outcome.mayHaveCharged) {
              await settleCost(workerDatabase().db, ctx, reservation.reservationId, 0);
            }
            return null;
          } else {
            // A failed call may still have been billed, so its reservation stays as spent.
            await recordEventOnce(ctx, input.runId, "tool.failed", idempotencyKey, {
              tool: tool.name,
              index,
              error: outcome.error,
            });
            return null;
          }
        },
        {
          name: `record-${index}`,
          retriesAllowed: true,
          maxAttempts: 5,
          intervalSeconds: 1,
          backoffRate: 2,
        },
      );

      if (!outcome.ok && "stopped" in outcome) {
        const scope = outcome.stopped;
        await DBOS.runStep(
          () => finishRun(workerDatabase().db, ctx, input.runId, "capped", scope),
          finishStep("finish-stopped"),
        );
        return { status: "capped", calls, scope };
      }

      if (outcome.ok) {
        calls += 1;
        consecutiveFailures = 0;
        if (overrunUsd) {
          // The tool cost more than its stated maximum, so its estimates cannot be trusted for the cap.
          await DBOS.runStep(
            () =>
              finishRun(
                workerDatabase().db,
                ctx,
                input.runId,
                "halted",
                "cost_overrun",
              ),
            finishStep("finish-overrun"),
          );
          return { status: "halted", calls, reason: "cost_overrun" };
        }
        continue;
      }
      consecutiveFailures += 1;
      if (consecutiveFailures >= threshold) {
        await DBOS.runStep(
          async () => {
            await recordEventOnce(ctx, input.runId, "circuit.opened", idempotencyKey, {
              tool: tool.name,
              consecutiveFailures,
            });
            await finishRun(
              workerDatabase().db,
              ctx,
              input.runId,
              "halted",
              "circuit_open",
            );
          },
          finishStep("finish-halted"),
        );
        return { status: "halted", calls, reason: "circuit_open" };
      }
    }

    // A run shared by several workflows names its owner in workflow_id, and only the owner (or the
    // sole workflow of a run with no owner) marks it completed; a cap or a halt stops it for all.
    await DBOS.runStep(
      async () => {
        const run = await getRun(workerDatabase().db, ctx, input.runId);
        if (run.workflowId === null || run.workflowId === workflowId) {
          await finishRun(workerDatabase().db, ctx, input.runId, "completed");
        }
      },
      finishStep("finish-completed"),
    );
    return { status: "completed", calls };
  }
}

export const meteredRun = DBOS.registerWorkflow(meteredRunWorkflow, {
  name: "meteredRun",
});
