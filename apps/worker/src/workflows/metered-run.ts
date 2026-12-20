import { DBOS } from "@dbos-inc/dbos-sdk";
import type { Actor } from "@marketing-agents/core";
import {
  appendRunResult,
  finishRun,
  recordEvent,
  reserveCost,
  settleCost,
  tenantContext,
} from "@marketing-agents/db";
import { billableTool } from "../costs/billable-tools";
import { workerDatabase } from "../runtime";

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
  | { status: "halted"; calls: number; reason: "circuit_open" };

type CallOutcome = { ok: true; output: unknown; costUsd: number } | { ok: false; error: string };

async function meteredRunWorkflow(input: MeteredRunInput): Promise<MeteredRunResult> {
  const ctx = tenantContext(input.tenantId, input.actor);
  const tool = billableTool(input.tool);
  const threshold = input.breakerThreshold ?? 3;
  const workflowId = DBOS.workflowID!;
  let calls = 0;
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
      { name: `reserve-${index}` },
    );
    if (!reservation.ok) {
      await DBOS.runStep(() => finishRun(workerDatabase().db, ctx, input.runId, "capped", reservation.scope), {
        name: "finish-capped",
      });
      return { status: "capped", calls, scope: reservation.scope };
    }

    // The call step only wraps the tool, so a failure here is the tool's own failure.
    const outcome: CallOutcome = await DBOS.runStep(
      async () => {
        try {
          const { output, costUsd } = await tool.call(toolInput, { idempotencyKey });
          return { ok: true, output, costUsd } as const;
        } catch (error) {
          return { ok: false, error: (error as Error).message.slice(0, 500) } as const;
        }
      },
      { name: `call-${index}` },
    );

    // Recording is a separate, retried step: a database error is never counted as a tool failure,
    // and a retry cannot add the same call's result twice.
    await DBOS.runStep(
      async () => {
        if (outcome.ok) {
          await settleCost(workerDatabase().db, ctx, reservation.reservationId, outcome.costUsd);
          await appendRunResult(workerDatabase().db, ctx, input.runId, { callId: idempotencyKey, index, output: outcome.output });
        } else {
          // A failed call may still have been billed, so its reservation stays as spent.
          await recordEvent(workerDatabase().db, ctx, {
            type: "tool.failed",
            runId: input.runId,
            payload: { tool: tool.name, index, error: outcome.error },
          });
        }
      },
      { name: `record-${index}`, retriesAllowed: true, maxAttempts: 5, intervalSeconds: 1, backoffRate: 2 },
    );

    if (outcome.ok) {
      calls += 1;
      consecutiveFailures = 0;
      continue;
    }
    consecutiveFailures += 1;
    if (consecutiveFailures >= threshold) {
      await DBOS.runStep(
        async () => {
          await recordEvent(workerDatabase().db, ctx, {
            type: "circuit.opened",
            runId: input.runId,
            payload: { tool: tool.name, consecutiveFailures },
          });
          await finishRun(workerDatabase().db, ctx, input.runId, "halted", "circuit_open");
        },
        { name: "finish-halted" },
      );
      return { status: "halted", calls, reason: "circuit_open" };
    }
  }

  await DBOS.runStep(() => finishRun(workerDatabase().db, ctx, input.runId, "completed"), { name: "finish-completed" });
  return { status: "completed", calls };
}

export const meteredRun = DBOS.registerWorkflow(meteredRunWorkflow, { name: "meteredRun" });
