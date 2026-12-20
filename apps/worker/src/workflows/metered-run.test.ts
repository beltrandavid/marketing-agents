import { DBOS } from "@dbos-inc/dbos-sdk";
import { getRun, listEvents, runSpendUsd, startRun, type DatabaseHandle, type TenantContext } from "@marketing-agents/db";
import { makeTenant, openTestDatabase, testAgent } from "@marketing-agents/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inject } from "vitest";
import { registerBillableTool } from "../costs/billable-tools";
import { launchWorkflows, setWorkerDatabase, shutdownWorkflows } from "../runtime";
import { meteredRun } from "./metered-run";

let handle: DatabaseHandle;
let executed = 0;
let failing = 0;

registerBillableTool({
  name: "fake.lookup",
  category: "data_vendor",
  estimateUsd: 0.3,
  call: async (input: unknown) => {
    executed += 1;
    // Hold the call open briefly so concurrent workflows overlap.
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { output: { looked_up: input }, costUsd: 0.3 };
  },
});

registerBillableTool({
  name: "fake.broken",
  category: "model",
  estimateUsd: 0.01,
  call: async () => {
    failing += 1;
    throw new Error("upstream unavailable");
  },
});

beforeAll(async () => {
  handle = openTestDatabase();
  setWorkerDatabase(handle);
  await launchWorkflows({ systemDatabaseUrl: inject("databaseUrl"), name: "marketing-agents-test" });
});

afterAll(async () => {
  await shutdownWorkflows();
  await handle?.close();
});

async function newRun(ctx: TenantContext) {
  return startRun(handle.db, ctx, { kind: "test", agent: "test-agent", costCapUsd: 1 });
}

const base = (ctx: TenantContext, runId: string) => ({
  tenantId: ctx.tenantId,
  actor: testAgent,
  runId,
  agent: "test-agent",
  // A high platform cap, so other test files' vendor spend this month cannot interfere.
  limits: { dataVendorMonthlyCapUsd: 1_000_000 },
});

describe("msf WI-04-T03: a run stops cleanly at its cost cap", () => {
  it("stops after three 0.30 calls under a 1.00 cap, keeps partial results, and records a cap event", async () => {
    const ctx = await makeTenant(handle);
    const run = await newRun(ctx);
    executed = 0;
    const result = await meteredRun({ ...base(ctx, run.id), tool: "fake.lookup", inputs: ["a", "b", "c", "d", "e"] });

    expect(result).toEqual({ status: "capped", calls: 3, scope: "run" });
    expect(executed).toBe(3);
    const stored = await getRun(handle.db, ctx, run.id);
    expect(stored.status).toBe("capped");
    expect(stored.stopReason).toBe("run");
    expect(stored.partialResults).toHaveLength(3);
    expect(await runSpendUsd(handle.db, ctx, run.id)).toBe("0.9000");
    const capEvents = await listEvents(handle.db, ctx, { type: "cost.cap_reached", runId: run.id });
    expect(capEvents).toHaveLength(1);
    expect(capEvents[0]!.payload).toMatchObject({ scope: "run", capUsd: "1.0000", spentUsd: "0.9000", requestedUsd: "0.3000" });
    expect(await listEvents(handle.db, ctx, { type: "run.capped", runId: run.id })).toHaveLength(1);
  });

  it("opens the circuit breaker after three consecutive failures and halts the run", async () => {
    const ctx = await makeTenant(handle);
    const run = await newRun(ctx);
    failing = 0;
    const result = await meteredRun({ ...base(ctx, run.id), tool: "fake.broken", inputs: [1, 2, 3, 4, 5] });
    expect(result).toEqual({ status: "halted", calls: 0, reason: "circuit_open" });
    expect(failing).toBe(3);
    expect((await getRun(handle.db, ctx, run.id)).status).toBe("halted");
    expect(await listEvents(handle.db, ctx, { type: "circuit.opened", runId: run.id })).toHaveLength(1);
  });

  it("does not repeat a finished workflow when it is started again with the same id", async () => {
    const ctx = await makeTenant(handle);
    const run = await newRun(ctx);
    executed = 0;
    const workflowID = `replay-${run.id}`;
    const input = { ...base(ctx, run.id), tool: "fake.lookup", inputs: ["a"] };
    await (await DBOS.startWorkflow(meteredRun, { workflowID })(input)).getResult();
    await (await DBOS.startWorkflow(meteredRun, { workflowID })(input)).getResult();
    expect(executed).toBe(1);
    expect(await runSpendUsd(handle.db, ctx, run.id)).toBe("0.3000");
  });
});

describe("msf WI-04-T04: concurrent calls cannot overspend the cost cap", () => {
  it("lets at most three of four simultaneous 0.30 calls run under a 1.00 cap", async () => {
    const ctx = await makeTenant(handle);
    const run = await newRun(ctx);
    executed = 0;
    const handles = await Promise.all(
      ["w", "x", "y", "z"].map((name) => DBOS.startWorkflow(meteredRun)({ ...base(ctx, run.id), tool: "fake.lookup", inputs: [name] })),
    );
    const results = await Promise.all(handles.map((workflow) => workflow.getResult()));

    expect(results.filter((result) => result.status === "completed")).toHaveLength(3);
    expect(results.filter((result) => result.status === "capped")).toHaveLength(1);
    expect(executed).toBe(3);
    expect(Number(await runSpendUsd(handle.db, ctx, run.id))).toBeLessThanOrEqual(1);
    expect(await listEvents(handle.db, ctx, { type: "cost.cap_reached", runId: run.id })).toHaveLength(1);
  });

  it("enforces the platform-wide data-vendor cap across tenants", async () => {
    const first = await makeTenant(handle);
    const second = await makeTenant(handle);
    const runA = await newRun(first);
    const runB = await newRun(second);
    // Whatever other tests spent this month, allow exactly one more 0.30 call platform-wide.
    const { sql } = await import("drizzle-orm");
    const [row] = await handle.db.execute<{ total: string }>(
      sql`SELECT coalesce(sum(amount_usd), 0)::text AS total FROM cost_entries WHERE category = 'data_vendor' AND recorded_at >= date_trunc('month', now())`,
    ).then((result) => result.rows);
    const limits = { dataVendorMonthlyCapUsd: Number(row!.total) + 0.45 };
    const a = await meteredRun({ ...base(first, runA.id), limits, tool: "fake.lookup", inputs: ["only"] });
    const b = await meteredRun({ ...base(second, runB.id), limits, tool: "fake.lookup", inputs: ["refused"] });
    expect(a.status).toBe("completed");
    expect(b).toMatchObject({ status: "capped", scope: "platform_data_vendor_month" });
  });
});
