import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "./client";
import { AccessRefusedError, OperatorRequiredError, ValidationError } from "./errors";
import { recordConsent } from "./repositories/consent";
import { approveContract, saveContract } from "./repositories/contracts";
import { callGate, DEFAULT_TENANT_MONTHLY_CAP_USD, finishRun, getRun, MAX_RUN_CAP_USD, monthlyCostSummary, reserveCost, settleCost, startRun } from "./repositories/costs";
import { writeContactPoint, writeOrganization } from "./repositories/entities";
import { listEvents } from "./repositories/events";
import { createTenant, getTenant, setKillSwitch, setTenantLimits } from "./repositories/tenants";
import { clearToolStop, isToolStopped, listToolStops, recordToolOutcome } from "./repositories/tool-stops";
import { costEntries } from "./schema";
import { asOperator, externalSource, makeTenant, openTestDatabase, testAgent, testOperator } from "./testing";
import type { TenantContext } from "./tenant-context";

let handle: DatabaseHandle;

beforeAll(() => {
  handle = openTestDatabase();
});

afterAll(async () => {
  await handle?.close();
});

// Tool stops are platform-wide, so each test stops a tool of its own.
const uniqueTool = () => `test.stop-${randomUUID().slice(0, 8)}`;

const call = (runId: string, tool: string, key: string, amountUsd = 0.1) => ({
  runId,
  agent: "test-agent",
  category: "model" as const,
  tool,
  amountUsd,
  idempotencyKey: key,
  description: "cost stop test",
});

const newRun = (ctx: TenantContext) => startRun(handle.db, ctx, { kind: "test", agent: "test-agent", costCapUsd: 5 });

describe("msf WI-24-T01: a call that costs more than its maximum stops the tool for every tenant", () => {
  it("refuses new and already reserved calls to the tool in every tenant until an operator clears the stop", async () => {
    const tool = uniqueTool();
    const other = uniqueTool();
    const first = await makeTenant(handle);
    const second = await makeTenant(handle);
    const runA = await newRun(first);
    const runB = await newRun(second);
    const over = await reserveCost(handle.db, first, call(runA.id, tool, "over"));
    const waiting = await reserveCost(handle.db, second, call(runB.id, tool, "waiting"));
    if (!over.ok || !waiting.ok) throw new Error("setup");
    expect(await callGate(handle.db, second, { runId: runB.id, tool })).toEqual({ open: true });

    // The provider billed 0.45 for a call whose stated maximum was 0.10.
    expect(await settleCost(handle.db, first, over.reservationId, 0.45)).toEqual({ overrunUsd: "0.3500" });
    expect(await isToolStopped(handle.db, tool)).toBe(true);
    expect((await listToolStops(handle.db)).find((stop) => stop.tool === tool)).toMatchObject({ reason: "cost_overrun", openedByTenantId: first.tenantId, clearedAt: null });
    expect((await listEvents(handle.db, first, { type: "tool.stopped", runId: runA.id })).map((event) => [event.subjectId, event.payload])).toEqual([[tool, { reason: "cost_overrun" }]]);

    // The other tenant's call that was reserved but not yet made does not start, and no new one is reserved.
    expect(await callGate(handle.db, second, { runId: runB.id, tool })).toEqual({ open: false, scope: "tool_stopped" });
    expect(await reserveCost(handle.db, second, call(runB.id, tool, "next"))).toMatchObject({ ok: false, scope: "tool_stopped" });
    // The run whose call overran is halted with it, so it starts nothing more; a new run of that tenant meets the stop.
    expect(await reserveCost(handle.db, first, call(runA.id, tool, "again"))).toMatchObject({ ok: false, scope: "run_not_running" });
    expect(await reserveCost(handle.db, first, call((await newRun(first)).id, tool, "again-new-run"))).toMatchObject({ ok: false, scope: "tool_stopped" });
    expect((await listEvents(handle.db, second, { type: "cost.refused", runId: runB.id }))[0]!.payload).toMatchObject({ scope: "tool_stopped", tool });
    // Other tools carry on, and a settlement within the maximum stops nothing.
    const fine = await reserveCost(handle.db, second, call(runB.id, other, "fine"));
    if (!fine.ok) throw new Error("setup");
    expect(await settleCost(handle.db, second, fine.reservationId, 0.1)).toEqual({ overrunUsd: null });
    expect(await isToolStopped(handle.db, other)).toBe(false);
    // A second overrun while stopped (a call already in flight) is recorded in full and adds no second stop.
    expect(await settleCost(handle.db, second, waiting.reservationId, 0.2)).toEqual({ overrunUsd: "0.1000" });
    expect((await listToolStops(handle.db)).filter((stop) => stop.tool === tool)).toHaveLength(1);

    // Clearing is a person's decision.
    await expect(clearToolStop(handle.db, testAgent, tool)).rejects.toBeInstanceOf(OperatorRequiredError);
    expect(await clearToolStop(handle.db, testOperator, tool)).toBe(true);
    expect(await clearToolStop(handle.db, testOperator, tool)).toBe(false);
    expect(await reserveCost(handle.db, second, call(runB.id, tool, "after"))).toMatchObject({ ok: false, scope: "run_not_running" });
    expect(await reserveCost(handle.db, second, call((await newRun(second)).id, tool, "after-new-run"))).toMatchObject({ ok: true });
    expect(await listEvents(handle.db, first, { type: "tool.resumed" })).toHaveLength(1);
  });

  it("does not read the binary noise in a sum of prices as an overrun", async () => {
    const tool = uniqueTool();
    const ctx = await makeTenant(handle);
    const run = await newRun(ctx);
    const reserved = await reserveCost(handle.db, ctx, call(run.id, tool, "three-results", 0.3));
    if (!reserved.ok) throw new Error("setup");
    // Three results at 0.10 each: 0.30000000000000004 in floating point, and exactly the maximum.
    expect(3 * 0.1).not.toBe(0.3);
    expect(await settleCost(handle.db, ctx, reserved.reservationId, 3 * 0.1)).toEqual({ overrunUsd: null });
    expect(await isToolStopped(handle.db, tool)).toBe(false);
    // The smallest real overrun still counts.
    const next = await reserveCost(handle.db, ctx, call(run.id, tool, "one-more", 0.3));
    if (!next.ok) throw new Error("setup");
    expect(await settleCost(handle.db, ctx, next.reservationId, 0.3001)).toEqual({ overrunUsd: "0.0001" });
    expect(await clearToolStop(handle.db, testOperator, tool)).toBe(true);
  });
});

describe("msf WI-24-T01: a call that costs more than its maximum stops the tool for every tenant", () => {
  const overrun = async (ctx: TenantContext, tool: string) => {
    const run = await newRun(ctx);
    const reserved = await reserveCost(handle.db, ctx, call(run.id, tool, `over-${randomUUID()}`));
    if (!reserved.ok) throw new Error(`setup: ${reserved.scope}`);
    expect((await settleCost(handle.db, ctx, reserved.reservationId, 0.5)).overrunUsd).toBe("0.4000");
    return run;
  };

  it("halts the run in the transaction that records the overrun", async () => {
    const ctx = await makeTenant(handle);
    const tool = uniqueTool();
    const run = await overrun(ctx, tool);
    // The workflow's own halt comes in a later step. Another workflow sharing the run must not start a call before it.
    expect(await getRun(handle.db, ctx, run.id)).toMatchObject({ status: "halted", stopReason: "cost_overrun" });
    expect(await reserveCost(handle.db, ctx, call(run.id, uniqueTool(), `next-${randomUUID()}`))).toMatchObject({ ok: false, scope: "run_not_running" });
    const halts = async () => (await listEvents(handle.db, ctx, { type: "run.halted", subjectId: run.id })).length;
    expect(await halts()).toBe(1);
    await finishRun(handle.db, ctx, run.id, "halted", "cost_overrun");
    expect(await halts()).toBe(1);
    await clearToolStop(handle.db, testOperator, tool);
  });

  it("clears only the stop an admin was shown", async () => {
    const ctx = await makeTenant(handle);
    const tool = uniqueTool();
    const shown = async () => (await listToolStops(handle.db)).find((stop) => stop.tool === tool)!;
    await overrun(ctx, tool);
    const first = await shown();
    expect(await clearToolStop(handle.db, testOperator, tool, { stopId: first.id })).toBe(true);
    // A later overrun stops the tool again. A form still showing the first stop must not clear the new one.
    await overrun(ctx, tool);
    expect(await clearToolStop(handle.db, testOperator, tool, { stopId: first.id })).toBe(false);
    expect(await isToolStopped(handle.db, tool)).toBe(true);
    expect(await clearToolStop(handle.db, testOperator, tool, { stopId: (await shown()).id })).toBe(true);
    expect(await isToolStopped(handle.db, tool)).toBe(false);
  });
});

describe("msf WI-24-T02: consecutive failures are counted per run, across workflows", () => {
  it("adds failures recorded by different workflows, starts again on a success, and ignores a repeated record", async () => {
    const ctx = await makeTenant(handle);
    const run = await newRun(ctx);
    const outcome = (workflow: string, index: number, error?: string, tool = "test.flaky") =>
      recordToolOutcome(handle.db, ctx, { runId: run.id, tool, callId: `${workflow}:${index}`, index, error });
    expect(await outcome("wf-a", 0, "timeout")).toEqual({ consecutiveFailures: 1 });
    expect(await outcome("wf-b", 0, "timeout")).toEqual({ consecutiveFailures: 2 });
    // A retried step records the same call again: nothing is counted twice.
    expect(await outcome("wf-b", 0, "timeout")).toEqual({ consecutiveFailures: 2 });
    // Another tool in the same run has its own count.
    expect(await outcome("wf-a", 1, "timeout", "test.other")).toEqual({ consecutiveFailures: 1 });
    expect(await outcome("wf-c", 0)).toEqual({ consecutiveFailures: 0 });
    // Recorded again after another workflow's success moved the shared count, a call still gets the count its
    // first recording produced, so a run that had reached its threshold still halts.
    expect(await outcome("wf-b", 0, "timeout")).toEqual({ consecutiveFailures: 2 });
    expect(await outcome("wf-a", 2, "timeout")).toEqual({ consecutiveFailures: 1 });
    // Simultaneous failures from several workflows are each counted.
    const racing = await Promise.all(["wf-d", "wf-e", "wf-f"].map((workflow) => outcome(workflow, 0, "timeout")));
    expect(racing.map((result) => result.consecutiveFailures).sort()).toEqual([2, 3, 4]);
    expect(await listEvents(handle.db, ctx, { type: "tool.failed", runId: run.id })).toHaveLength(7);
    // Another run starts from zero.
    const next = await newRun(ctx);
    expect(await recordToolOutcome(handle.db, ctx, { runId: next.id, tool: "test.flaky", callId: "wf-a:0", index: 0, error: "timeout" })).toEqual({ consecutiveFailures: 1 });
    await expect(recordToolOutcome(handle.db, await makeTenant(handle), { runId: run.id, tool: "test.flaky", callId: "x:0", index: 0, error: "timeout" })).rejects.toThrow();
  });
});

describe("msf WI-24-T02: consecutive failures are counted per run, across workflows", () => {
  it("refuses another tenant's run before it counts anything", async () => {
    const ctx = await makeTenant(handle);
    const other = await makeTenant(handle);
    const run = await newRun(other);
    const outcome = () => recordToolOutcome(handle.db, ctx, { runId: run.id, tool: uniqueTool(), callId: randomUUID(), index: 0, error: "boom" });
    await expect(outcome()).rejects.toBeInstanceOf(AccessRefusedError);
    expect((await listEvents(handle.db, ctx, { type: "access.refused" })).length).toBeGreaterThan(0);
    await expect(recordToolOutcome(handle.db, ctx, { runId: randomUUID(), tool: uniqueTool(), callId: randomUUID(), index: 0 })).rejects.toBeInstanceOf(AccessRefusedError);
  });
});

describe("msf WI-24-T03: every tenant and run has a cap, and an overrun always counts in a month", () => {
  it("gives a new tenant the default monthly cap, and lets only an operator change it", async () => {
    const tenant = await createTenant(handle.db, testOperator, { name: "No cap given", slug: `nocap-${randomUUID().slice(0, 8)}` });
    expect(tenant).toMatchObject({ monthlyCostCapUsd: `${DEFAULT_TENANT_MONTHLY_CAP_USD}.0000`, freshnessDays: 90 });
    const ctx = asOperator({ tenantId: tenant.id, actor: testOperator });
    const run = await newRun(ctx);
    expect(await reserveCost(handle.db, ctx, call(run.id, "test.tool", "a", 4))).toMatchObject({ ok: true });

    await expect(setTenantLimits(handle.db, { ...ctx, actor: testAgent }, { monthlyCostCapUsd: 1000, freshnessDays: 90 })).rejects.toBeInstanceOf(OperatorRequiredError);
    await expect(setTenantLimits(handle.db, ctx, { monthlyCostCapUsd: -1, freshnessDays: 0 })).rejects.toBeInstanceOf(ValidationError);
    const lowered = await setTenantLimits(handle.db, ctx, { monthlyCostCapUsd: 4.5, freshnessDays: 60 });
    expect(lowered).toMatchObject({ monthlyCostCapUsd: "4.5000", freshnessDays: 60, version: tenant.version + 1 });
    expect(await reserveCost(handle.db, ctx, call(run.id, "test.tool", "b", 0.6))).toMatchObject({ ok: false, scope: "tenant_month", capUsd: "4.5000", spentUsd: "4.0000" });
    expect((await listEvents(handle.db, ctx, { type: "tenant.limits_changed" }))[0]!.payload).toEqual({
      from: { monthlyCostCapUsd: "100.0000", freshnessDays: 90 },
      to: { monthlyCostCapUsd: "4.5000", freshnessDays: 60 },
    });
    expect((await getTenant(handle.db, ctx))!.monthlyCostCapUsd).toBe("4.5000");
  });

  it("refuses a run cap above the platform maximum", async () => {
    const ctx = await makeTenant(handle);
    await expect(startRun(handle.db, ctx, { kind: "test", agent: "test-agent", costCapUsd: MAX_RUN_CAP_USD + 0.01 })).rejects.toBeInstanceOf(ValidationError);
    expect((await startRun(handle.db, ctx, { kind: "test", agent: "test-agent", costCapUsd: MAX_RUN_CAP_USD })).costCapUsd).toBe("100.0000");
  });

  it("counts an overrun settled after the month ended in the month it is settled, and a refund in the month it was reserved", async () => {
    const tool = uniqueTool();
    const ctx = await makeTenant(handle);
    const run = await newRun(ctx);
    // Two calls reserved late last month, as a worker that was down over the month end leaves them.
    const lastMonth = sql`date_trunc('month', now()) - interval '2 days'`;
    const reservedLastMonth = async (key: string) => {
      const [row] = await handle.db
        .insert(costEntries)
        .values({ tenantId: ctx.tenantId, runId: run.id, agent: "test-agent", category: "model", tool, entryType: "reservation", amountUsd: "1.0000", idempotencyKey: key, description: "reserved last month", recordedAt: lastMonth })
        .returning({ id: costEntries.id });
      return row!.id;
    };
    const cheaper = await reservedLastMonth("cheaper");
    const dearer = await reservedLastMonth("dearer");
    expect(await monthlyCostSummary(handle.db, ctx)).toEqual([]);

    // The refund belongs to last month: it frees nothing in this one.
    await settleCost(handle.db, ctx, cheaper, 0.25);
    expect(await monthlyCostSummary(handle.db, ctx)).toEqual([]);
    // The overrun was spent and is in no closed month's total, so it counts now.
    expect(await settleCost(handle.db, ctx, dearer, 3)).toEqual({ overrunUsd: "2.0000" });
    expect(await monthlyCostSummary(handle.db, ctx)).toEqual([{ agent: "test-agent", category: "model", totalUsd: "2.0000" }]);
    await clearToolStop(handle.db, testOperator, tool);
  });

  it("stops a run that is no longer running from reserving, whatever its cap", async () => {
    const ctx = await makeTenant(handle);
    const run = await newRun(ctx);
    await finishRun(handle.db, ctx, run.id, "halted", "circuit_open");
    expect(await reserveCost(handle.db, ctx, call(run.id, "test.tool", "late"))).toMatchObject({ ok: false, scope: "run_not_running" });
    expect((await getRun(handle.db, ctx, run.id)).stopReason).toBe("circuit_open");
  });
});

describe("msf WI-24-T04: decisions that let agents spend or send belong to an operator", () => {
  it("lets only an operator approve a contract, and lets nobody edit or delete a stored version", async () => {
    const ctx = await makeTenant(handle);
    const draft = await saveContract(handle.db, ctx, { kind: "business_profile", data: { name: "Approval Test Co", businessModel: "b2b", jurisdictions: ["US-CA"] } });
    await expect(approveContract(handle.db, ctx, draft.contractId, 1)).rejects.toBeInstanceOf(OperatorRequiredError);
    const approved = await approveContract(handle.db, asOperator(ctx), draft.contractId, 1);
    expect(approved.approvedBy).toMatch(/^operator:/);
    // Drizzle wraps a database error; the trigger's own message is its cause.
    const refusal = (statement: ReturnType<typeof sql>) =>
      handle.db.execute(statement).then(
        () => "accepted",
        (error: { cause?: { message?: string } }) => error.cause?.message ?? String(error),
      );
    const mine = sql`tenant_id = ${ctx.tenantId} AND contract_id = ${draft.contractId}`;
    expect(await refusal(sql`UPDATE contract_versions SET data = '{}' WHERE ${mine}`)).toMatch(/immutable/);
    expect(await refusal(sql`UPDATE contract_versions SET approved_by = 'agent:x' WHERE ${mine}`)).toMatch(/immutable/);
    expect(await refusal(sql`DELETE FROM contract_versions WHERE ${mine}`)).toMatch(/immutable/);
  });

  it("lets anything engage the kill switch, and only an operator release it or create a tenant", async () => {
    const ctx = await makeTenant(handle);
    const run = await newRun(ctx);
    await setKillSwitch(handle.db, ctx, true);
    await expect(setKillSwitch(handle.db, ctx, false)).rejects.toBeInstanceOf(OperatorRequiredError);
    expect(await reserveCost(handle.db, ctx, call(run.id, uniqueTool(), "while-stopped"))).toMatchObject({ ok: false, scope: "kill_switch" });
    await setKillSwitch(handle.db, asOperator(ctx), false);
    expect(await reserveCost(handle.db, ctx, call(run.id, uniqueTool(), "after-release"))).toMatchObject({ ok: true });
    await expect(createTenant(handle.db, testAgent, { name: "Agent made", slug: `agent-${randomUUID().slice(0, 8)}`, monthlyCostCapUsd: 99_999 })).rejects.toBeInstanceOf(
      OperatorRequiredError,
    );
  });

  it("lets an agent record an opt-out but not a grant of consent", async () => {
    const ctx = await makeTenant(handle);
    const organization = await writeOrganization(handle.db, ctx, {
      fields: [{ field: "name", value: "Grant Test Co", provenance: externalSource("https://granttest.example/") }],
    });
    if (organization.outcome !== "created") throw new Error("setup");
    const { contactPoint } = await writeContactPoint(handle.db, ctx, {
      organizationId: organization.organizationId,
      channel: "email",
      value: "hello@granttest.example",
      obtainedVia: "published_on_business_site",
      permittedUses: ["marketing"],
      provenance: externalSource("https://granttest.example/contact"),
    });
    const record = (action: "grant" | "revoke") => ({
      action,
      ...(action === "grant" ? { basis: "express_consent" as const } : {}),
      purpose: "marketing" as const,
      channel: "email" as const,
      jurisdiction: "US-CA",
      evidence: { formId: "f1" },
      effectiveAt: new Date(Date.now() - 60_000),
    });
    const attempt = recordConsent(handle.db, ctx, contactPoint.id, record("grant"));
    await expect(attempt).rejects.toBeInstanceOf(ValidationError);
    await attempt.catch((error: ValidationError) => expect(error.fieldErrors).toEqual([{ path: "action", message: "An agent cannot record a grant of consent" }]));
    await recordConsent(handle.db, asOperator(ctx), contactPoint.id, record("grant"));
    await recordConsent(handle.db, { ...ctx, actor: { kind: "service", id: "inbound-form", version: "1" } }, contactPoint.id, record("grant"));
    await recordConsent(handle.db, ctx, contactPoint.id, record("revoke"));
    expect(await listEvents(handle.db, ctx, { type: "consent.granted", subjectId: contactPoint.id })).toHaveLength(2);
    expect(await listEvents(handle.db, ctx, { type: "consent.revoked", subjectId: contactPoint.id })).toHaveLength(1);
  });
});
