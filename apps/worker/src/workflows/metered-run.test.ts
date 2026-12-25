import { DBOS } from "@dbos-inc/dbos-sdk";
import {
  appendRunResult,
  clearToolStop,
  getEmployment,
  getRun,
  isToolStopped,
  listEvents,
  recordEvent,
  reserveCost,
  runSpendUsd,
  settleCost,
  startRun,
  writeOrganization,
  writePerson,
  type DatabaseHandle,
  type TenantContext,
} from "@marketing-agents/db";
import { externalSource, makeTenant, openTestDatabase, testAgent, testOperator } from "@marketing-agents/db/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inject } from "vitest";
import { registerBillableTool } from "../costs/billable-tools";
import { launchWorkflows, setWorkerDatabase, shutdownWorkflows } from "../runtime";
import { meteredRun } from "./metered-run";
import { ROLE_STATUS_SWEEP, roleStatusSweep, scheduleRoleStatusSweep } from "./role-status-sweep";

let handle: DatabaseHandle;
let executed = 0;
let failing = 0;

registerBillableTool({
  name: "fake.lookup",
  category: "data_vendor",
  maxUsd: 0.3,
  call: async (input: unknown) => {
    executed += 1;
    // Hold the call open briefly so concurrent workflows overlap.
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { output: { looked_up: input }, costUsd: 0.3 };
  },
});

registerBillableTool({
  name: "fake.pricey",
  category: "model",
  maxUsd: 0.1,
  call: async () => ({ output: "expensive", costUsd: 0.5 }),
});

let limits: number[] = [];
registerBillableTool({
  name: "fake.limited",
  category: "model",
  maxUsd: 0.2,
  call: async (_input: unknown, context) => {
    limits.push(context.maxUsd);
    return { output: "within the limit", costUsd: 0.05 };
  },
});

registerBillableTool({
  name: "fake.flaky",
  category: "model",
  maxUsd: 0.01,
  call: async (input: unknown) => {
    if (input !== "ok") throw new Error("upstream unavailable");
    return { output: "ok", costUsd: 0.01 };
  },
});

registerBillableTool({
  name: "fake.throws-string",
  category: "model",
  maxUsd: 0.01,
  call: async () => {
    throw "plain string failure";
  },
});

registerBillableTool({
  name: "fake.broken",
  category: "model",
  maxUsd: 0.01,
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
    // A retried record step saves the same result index again; the run keeps one copy.
    await appendRunResult(handle.db, ctx, run.id, { callId: `${workflowID}:0`, index: 0, output: "again" });
    expect((await getRun(handle.db, ctx, run.id)).partialResults).toEqual([
      { callId: `${workflowID}:0`, index: 0, output: { looked_up: "a" } },
    ]);
  });
});

describe("msf WI-04-T03: failure handling", () => {
  it("refuses to register a tool whose maximum the ledger cannot record", () => {
    const tiny = (maxUsd: number) => () =>
      registerBillableTool({ name: `fake.tiny-${Math.round(maxUsd * 1e7)}`, category: "model", maxUsd, call: async () => ({ output: null, costUsd: 0 }) });
    // Both would be reserved as 0.0001 or 0.0002, and a call costing up to that would not read as an overrun.
    expect(tiny(0.00001)).toThrow(/0\.0001/);
    expect(tiny(0.00015)).toThrow(/0\.0001/);
    expect(tiny(0.0001)).not.toThrow();
  });

  it("halts the run when a call costs more than its stated maximum, recording the full cost", async () => {
    const ctx = await makeTenant(handle);
    const run = await newRun(ctx);
    const result = await meteredRun({ ...base(ctx, run.id), tool: "fake.pricey", inputs: [1, 2] });
    expect(result).toEqual({ status: "halted", calls: 1, reason: "cost_overrun" });
    expect(await runSpendUsd(handle.db, ctx, run.id)).toBe("0.5000");
    expect(await listEvents(handle.db, ctx, { type: "cost.overrun", runId: run.id })).toHaveLength(1);
    await clearToolStop(handle.db, testOperator, "fake.pricey");
  });

  it("counts a rejection that is not an Error as a tool failure", async () => {
    const ctx = await makeTenant(handle);
    const run = await newRun(ctx);
    const result = await meteredRun({ ...base(ctx, run.id), tool: "fake.throws-string", inputs: [1, 2, 3] });
    expect(result).toEqual({ status: "halted", calls: 0, reason: "circuit_open" });
    const failures = await listEvents(handle.db, ctx, { type: "tool.failed", runId: run.id });
    expect(failures[0]!.payload).toMatchObject({ error: "plain string failure" });
  });

  it("marks the run failed when the tool is not registered", async () => {
    const ctx = await makeTenant(handle);
    const run = await newRun(ctx);
    const result = await meteredRun({ ...base(ctx, run.id), tool: "fake.missing", inputs: [1] });
    expect(result).toMatchObject({ status: "failed" });
    expect((await getRun(handle.db, ctx, run.id)).status).toBe("failed");
  });

  it("does not call a provider again after an interrupted attempt it cannot deduplicate", async () => {
    const ctx = await makeTenant(handle);
    const run = await newRun(ctx);
    const workflowID = `interrupted-${run.id}`;
    // What a crash mid-call leaves behind: the started marker, but no checkpointed result.
    await recordEvent(handle.db, ctx, { type: "tool.called", runId: run.id, payload: { callId: `${workflowID}:0` } });
    executed = 0;
    const result = await (
      await DBOS.startWorkflow(meteredRun, { workflowID })({ ...base(ctx, run.id), tool: "fake.lookup", inputs: ["a", "b"] })
    ).getResult();
    expect(executed).toBe(1);
    expect(result).toEqual({ status: "completed", calls: 1 });
    const failures = await listEvents(handle.db, ctx, { type: "tool.failed", runId: run.id });
    expect(failures[0]!.payload).toMatchObject({ index: 0, error: expect.stringMatching(/may have been charged/) });
  });
});

describe("msf WI-24-T05: a worker run honors a tool stop and the shared failure count", () => {
  it("gives each call its maximum cost, and after an overrun starts no call to that tool in another tenant's run", async () => {
    const first = await makeTenant(handle);
    const second = await makeTenant(handle);
    limits = [];
    const within = await meteredRun({ ...base(first, (await newRun(first)).id), tool: "fake.limited", inputs: [1, 2] });
    expect(within).toEqual({ status: "completed", calls: 2 });
    expect(limits).toEqual([0.2, 0.2]);

    const overRun = await newRun(first);
    expect(await meteredRun({ ...base(first, overRun.id), tool: "fake.pricey", inputs: [1, 2] })).toEqual({ status: "halted", calls: 1, reason: "cost_overrun" });
    expect(await isToolStopped(handle.db, "fake.pricey")).toBe(true);
    const otherRun = await newRun(second);
    expect(await meteredRun({ ...base(second, otherRun.id), tool: "fake.pricey", inputs: [1] })).toEqual({ status: "capped", calls: 0, scope: "tool_stopped" });
    expect(await runSpendUsd(handle.db, second, otherRun.id)).toBe("0.0000");
    expect((await getRun(handle.db, second, otherRun.id)).stopReason).toBe("tool_stopped");
    // Other tools are not affected.
    expect(await meteredRun({ ...base(second, (await newRun(second)).id), tool: "fake.limited", inputs: [1] })).toMatchObject({ status: "completed" });
    await clearToolStop(handle.db, testOperator, "fake.pricey");
  });
});

describe("msf WI-24-T05: a worker run honors a tool stop and the shared failure count", () => {
  it("halts a shared run when three workflows each fail once", async () => {
    const ctx = await makeTenant(handle);
    const run = await startRun(handle.db, ctx, { kind: "test", agent: "test-agent", costCapUsd: 1, workflowId: "coordinator" });
    const handles = await Promise.all(
      ["a", "b", "c"].map((name) => DBOS.startWorkflow(meteredRun)({ ...base(ctx, run.id), tool: "fake.flaky", inputs: [`fail-${name}`] })),
    );
    const results = await Promise.all(handles.map((workflow) => workflow.getResult()));
    // Each workflow saw one failure of its own; only the shared count reaches the threshold.
    expect(results.filter((result) => result.status === "halted")).toEqual([{ status: "halted", calls: 0, reason: "circuit_open" }]);
    expect(results.filter((result) => result.status === "completed")).toHaveLength(2);
    expect(await getRun(handle.db, ctx, run.id)).toMatchObject({ status: "halted", stopReason: "circuit_open" });
    const opened = await listEvents(handle.db, ctx, { type: "circuit.opened", runId: run.id });
    expect(opened.map((event) => event.payload)).toEqual([expect.objectContaining({ tool: "fake.flaky", consecutiveFailures: 3 })]);
    // The run is stopped for every workflow that shares it.
    expect(await meteredRun({ ...base(ctx, run.id), tool: "fake.flaky", inputs: ["ok"] })).toEqual({ status: "capped", calls: 0, scope: "run_not_running" });
  });

  it("starts the count again when any workflow's call succeeds", async () => {
    const ctx = await makeTenant(handle);
    const run = await startRun(handle.db, ctx, { kind: "test", agent: "test-agent", costCapUsd: 1, workflowId: "coordinator" });
    const go = (inputs: string[]) => meteredRun({ ...base(ctx, run.id), tool: "fake.flaky", inputs });
    expect(await go(["bad", "bad"])).toEqual({ status: "completed", calls: 0 });
    expect(await go(["ok"])).toEqual({ status: "completed", calls: 1 });
    expect(await go(["bad", "bad"])).toEqual({ status: "completed", calls: 0 });
    expect((await getRun(handle.db, ctx, run.id)).status).toBe("running");
    expect(await go(["bad", "never called"])).toEqual({ status: "halted", calls: 0, reason: "circuit_open" });
  });
});

describe("msf WI-21-T05: the expiry sweep stores unknown and writes events", () => {
  it("runs as a scheduled workflow, once per tick", async () => {
    const ctx = await makeTenant(handle);
    const organization = await writeOrganization(handle.db, ctx, {
      fields: [{ field: "name", value: "Sweep Test Co", provenance: externalSource("https://sweeptest.example/") }],
    });
    if (organization.outcome !== "created") throw new Error("setup");
    const listedAt = new Date(Date.now() - 80 * 86_400_000);
    const person = await writePerson(handle.db, ctx, {
      fields: [{ field: "fullName", value: "Robin Vale", provenance: externalSource("https://sweeptest.example/team", listedAt) }],
      role: { organizationId: organization.organizationId, title: "Office Manager", source: externalSource("https://sweeptest.example/team", listedAt) },
    });
    if (person.outcome !== "created") throw new Error("setup");
    expect((await getEmployment(handle.db, ctx, person.employmentId!)).status).toBe("active");

    // The tick that falls 11 days from now, when the role's 90 days have passed.
    // Other test files share this database, so this run is limited to its own tenant; the schedule sweeps them all.
    const tick = new Date(Date.now() + 11 * 86_400_000);
    const scope = { tenantIds: [ctx.tenantId] };
    const workflowID = `sweep-test-${ctx.tenantId}`;
    await (await DBOS.startWorkflow(roleStatusSweep, { workflowID })(tick, scope)).getResult();
    expect((await getEmployment(handle.db, ctx, person.employmentId!)).status).toBe("unknown");
    await (await DBOS.startWorkflow(roleStatusSweep, { workflowID })(tick, scope)).getResult();
    await (await DBOS.startWorkflow(roleStatusSweep, { workflowID: `${workflowID}-again` })(tick, scope)).getResult();
    const changes = await listEvents(handle.db, ctx, { type: "employment.status_changed", subjectId: person.employmentId! });
    expect(changes.map((event) => (event.payload as { to: string }).to)).toEqual(["unknown", "active"]);
    expect(changes[0]).toMatchObject({ actorKind: "service", actorId: ROLE_STATUS_SWEEP });

    await scheduleRoleStatusSweep();
    await scheduleRoleStatusSweep();
    const schedules = await DBOS.listSchedules({ scheduleNamePrefix: ROLE_STATUS_SWEEP });
    expect(schedules.map((schedule) => [schedule.scheduleName, schedule.schedule, schedule.status])).toEqual([[ROLE_STATUS_SWEEP, "15 9 * * *", "ACTIVE"]]);
    // Removed again, so the schedule cannot fire over the other test files' tenants.
    await DBOS.deleteSchedule(ROLE_STATUS_SWEEP);
  });

  it("decides with the time it runs at, so a late run cannot bring back a role a newer run expired", async () => {
    const ctx = await makeTenant(handle);
    const organization = await writeOrganization(handle.db, ctx, {
      fields: [{ field: "name", value: "Late Sweep Co", provenance: externalSource("https://latesweep.example/") }],
    });
    if (organization.outcome !== "created") throw new Error("setup");
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
    // Listed 100 days ago and stored 30 days ago, when that was still inside the 90-day window.
    const person = await writePerson(
      handle.db,
      ctx,
      {
        fields: [{ field: "fullName", value: "Morgan Reyes", provenance: externalSource("https://latesweep.example/team", daysAgo(100)) }],
        role: { organizationId: organization.organizationId, title: "Office Manager", source: externalSource("https://latesweep.example/team", daysAgo(100)) },
      },
      { now: daysAgo(30) },
    );
    if (person.outcome !== "created") throw new Error("setup");
    expect((await getEmployment(handle.db, ctx, person.employmentId!)).status).toBe("active");

    const scope = { tenantIds: [ctx.tenantId] };
    await (await DBOS.startWorkflow(roleStatusSweep, { workflowID: `sweep-today-${ctx.tenantId}` })(new Date(), scope)).getResult();
    expect((await getEmployment(handle.db, ctx, person.employmentId!)).status).toBe("unknown");
    // The tick from 30 days ago runs only now, after an outage. Its own date would put the role back inside the window.
    await (await DBOS.startWorkflow(roleStatusSweep, { workflowID: `sweep-late-${ctx.tenantId}` })(daysAgo(30), scope)).getResult();
    expect((await getEmployment(handle.db, ctx, person.employmentId!)).status).toBe("unknown");
    expect(await listEvents(handle.db, ctx, { type: "employment.status_changed", subjectId: person.employmentId! })).toHaveLength(2);
  });
});

describe("msf WI-04-T04: concurrent calls cannot overspend the cost cap", () => {
  it("lets at most three of four simultaneous 0.30 calls run under a 1.00 cap", async () => {
    const ctx = await makeTenant(handle);
    // A run shared by several workflows names an owner that finishes it.
    const run = await startRun(handle.db, ctx, { kind: "test", agent: "test-agent", costCapUsd: 1, workflowId: "coordinator" });
    executed = 0;
    const handles = await Promise.all(
      ["w", "x", "y", "z"].map((name) => DBOS.startWorkflow(meteredRun)({ ...base(ctx, run.id), tool: "fake.lookup", inputs: [name] })),
    );
    const results = await Promise.all(handles.map((workflow) => workflow.getResult()));

    expect(results.filter((result) => result.status === "completed")).toHaveLength(3);
    expect(results.filter((result) => result.status === "capped")).toHaveLength(1);
    expect(executed).toBe(3);
    // Every workflow's first call has index 0; each paid call still keeps its own output.
    const kept = (await getRun(handle.db, ctx, run.id)).partialResults as { output: { looked_up: string } }[];
    expect(kept).toHaveLength(3);
    expect(new Set(kept.map((result) => result.output.looked_up)).size).toBe(3);
    expect(Number(await runSpendUsd(handle.db, ctx, run.id))).toBeLessThanOrEqual(1);
    expect(await listEvents(handle.db, ctx, { type: "cost.cap_reached", runId: run.id })).toHaveLength(1);
  });

  // Keep this test last in the file: it fills the platform's monthly data-vendor budget. It is the
  // only test file that books data-vendor spend, and files share nothing else of the cap.
  it("enforces the platform-wide $100 data-vendor cap across tenants", async () => {
    const filler = await makeTenant(handle);
    const first = await makeTenant(handle);
    const second = await makeTenant(handle);
    const fillerRun = await startRun(handle.db, filler, { kind: "test", agent: "test-agent", costCapUsd: 100 });
    const runA = await newRun(first);
    const runB = await newRun(second);
    // Whatever earlier tests spent this month, book spend until 0.45 is left platform-wide.
    const { sql } = await import("drizzle-orm");
    const [row] = await handle.db.execute<{ total: string }>(
      sql`SELECT coalesce(sum(amount_usd), 0)::text AS total FROM cost_entries WHERE category = 'data_vendor' AND recorded_at >= date_trunc('month', now())`,
    ).then((result) => result.rows);
    const fill = Math.round((100 - Number(row!.total) - 0.45) * 10_000) / 10_000;
    const booked = await reserveCost(handle.db, filler, {
      runId: fillerRun.id,
      agent: "test-agent",
      category: "data_vendor",
      tool: "fake.filler",
      amountUsd: fill,
      idempotencyKey: `filler-${fillerRun.id}`,
      description: "Fill the platform budget",
    });
    expect(booked.ok).toBe(true);

    const a = await meteredRun({ ...base(first, runA.id), tool: "fake.lookup", inputs: ["only"] });
    const b = await meteredRun({ ...base(second, runB.id), tool: "fake.lookup", inputs: ["refused"] });
    expect(a.status).toBe("completed");
    expect(b).toMatchObject({ status: "capped", scope: "platform_data_vendor_month" });
    const capEvents = await listEvents(handle.db, second, { type: "cost.cap_reached", runId: runB.id });
    expect(capEvents[0]!.payload).toMatchObject({ scope: "platform_data_vendor_month", capUsd: "100.0000" });

    // Release the filler, so a rerun in the same database (watch mode) still has budget to use.
    if (!booked.ok) throw new Error("setup");
    await settleCost(handle.db, filler, booked.reservationId, 0);
  });
});
