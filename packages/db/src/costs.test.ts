import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "./client";
import { ValidationError, VersionConflictError } from "./errors";
import { callGate, capUnits, chargeUnits, finishRun, reserveCost, runSpendUsd, settleCost, startRun } from "./repositories/costs";
import { saveContract } from "./repositories/contracts";
import { costEntries } from "./schema";
import { listEvents, recordEvent } from "./repositories/events";
import { createTenant, setKillSwitch } from "./repositories/tenants";
import { TenantRequiredError } from "./errors";
import { asOperator, makeTenant, openTestDatabase, testAgent, testOperator } from "./testing";
import { tenantContext } from "./tenant-context";

let handle: DatabaseHandle;

beforeAll(() => {
  handle = openTestDatabase();
});

afterAll(async () => {
  await handle?.close();
});

const reservation = (runId: string, key: string, amountUsd = 0.1, tool = "test.tool") => ({
  runId,
  agent: "test-agent",
  category: "model" as const,
  tool,
  amountUsd,
  idempotencyKey: key,
  description: "cost edge case",
});

describe("msf WI-04-T04: cost records cannot be gamed around the caps", () => {
  it("rounds sub-unit charges up, so tiny charges still count against a cap", async () => {
    expect(chargeUnits(0.00004)).toBe(1n);
    expect(chargeUnits(0.3)).toBe(3000n);
    expect(chargeUnits(1e-11)).toBe(1n);
    expect(chargeUnits(0.00010000001)).toBe(2n);
    expect(chargeUnits(123.4567)).toBe(1234567n);
    expect(chargeUnits(0.00010000000000000002)).toBe(2n);
    expect(chargeUnits(1e21)).toBe(10_000_000_000_000_000_000_000_000n);
    expect(chargeUnits(0)).toBe(0n);
    const ctx = await makeTenant(handle);
    const run = await startRun(handle.db, ctx, { kind: "test", agent: "test-agent", costCapUsd: 0 });
    const result = await reserveCost(handle.db, ctx, reservation(run.id, "tiny", 0.00004));
    expect(result).toMatchObject({ ok: false, scope: "run" });
  });

  it("replays a key only for the same request, and keeps :settle for settlements", async () => {
    const ctx = await makeTenant(handle);
    const run = await startRun(handle.db, ctx, { kind: "test", agent: "test-agent", costCapUsd: 1 });
    const other = await startRun(handle.db, ctx, { kind: "test", agent: "test-agent", costCapUsd: 1 });
    const first = await reserveCost(handle.db, ctx, reservation(run.id, "same-key"));
    expect(await reserveCost(handle.db, ctx, reservation(run.id, "same-key"))).toMatchObject({ ok: true, replayed: true });
    await expect(reserveCost(handle.db, ctx, reservation(other.id, "same-key"))).rejects.toBeInstanceOf(VersionConflictError);
    await expect(reserveCost(handle.db, ctx, reservation(run.id, "same-key", 0.2))).rejects.toBeInstanceOf(VersionConflictError);
    await expect(reserveCost(handle.db, ctx, reservation(run.id, "same-key:settle"))).rejects.toBeInstanceOf(ValidationError);

    if (!first.ok) throw new Error("setup");
    await settleCost(handle.db, ctx, first.reservationId, 0.05);
    await settleCost(handle.db, ctx, first.reservationId, 0.07);
    expect(await runSpendUsd(handle.db, ctx, run.id)).toBe("0.0500");
  });

  it("records an overrun in full and reports it to the caller", async () => {
    const ctx = await makeTenant(handle);
    const run = await startRun(handle.db, ctx, { kind: "test", agent: "test-agent", costCapUsd: 1 });
    const booked = await reserveCost(handle.db, ctx, reservation(run.id, "over", 0.1, "test.overrun"));
    if (!booked.ok) throw new Error("setup");
    expect(await settleCost(handle.db, ctx, booked.reservationId, 5)).toEqual({ overrunUsd: "4.9000" });
    // A repeated settlement reports what was recorded the first time.
    expect(await settleCost(handle.db, ctx, booked.reservationId, 0.01)).toEqual({ overrunUsd: "4.9000" });
    expect(await runSpendUsd(handle.db, ctx, run.id)).toBe("5.0000");
    expect(await listEvents(handle.db, ctx, { type: "cost.overrun", runId: run.id })).toHaveLength(1);
  });

  it("refuses every billable call while the tenant's kill switch is on", async () => {
    const ctx = await makeTenant(handle);
    const run = await startRun(handle.db, ctx, { kind: "test", agent: "test-agent", costCapUsd: 1 });
    expect(await reserveCost(handle.db, ctx, reservation(run.id, "before"))).toMatchObject({ ok: true });
    await setKillSwitch(handle.db, ctx, true);
    expect(await reserveCost(handle.db, ctx, reservation(run.id, "stopped"))).toMatchObject({ ok: false, scope: "kill_switch" });
    // Replaying a reservation made before the switch was engaged is refused too.
    expect(await reserveCost(handle.db, ctx, reservation(run.id, "before"))).toMatchObject({ ok: false, scope: "kill_switch" });
    await setKillSwitch(handle.db, asOperator(ctx), false);
    expect(await reserveCost(handle.db, ctx, reservation(run.id, "resumed"))).toMatchObject({ ok: true });
  });

  it("rounds caps down, so a cap never allows more than was asked", async () => {
    expect(capUnits(0.10006)).toBe(1000n);
    expect(capUnits(0.1)).toBe(1000n);
    const ctx = await makeTenant(handle);
    const run = await startRun(handle.db, ctx, { kind: "test", agent: "test-agent", costCapUsd: 0.10006 });
    expect(run.costCapUsd).toBe("0.1000");
    expect(await reserveCost(handle.db, ctx, reservation(run.id, "just-over", 0.1001))).toMatchObject({ ok: false, scope: "run" });
  });

  it("refuses a replayed reservation once its run has stopped", async () => {
    const ctx = await makeTenant(handle);
    const run = await startRun(handle.db, ctx, { kind: "test", agent: "test-agent", costCapUsd: 1 });
    expect(await reserveCost(handle.db, ctx, reservation(run.id, "early"))).toMatchObject({ ok: true });
    await finishRun(handle.db, ctx, run.id, "halted", "stopped by another workflow");
    expect(await reserveCost(handle.db, ctx, reservation(run.id, "early"))).toMatchObject({ ok: false, scope: "run_not_running" });
  });

  it("uses one spelling of a tenant id, so both spellings share one cost lock", async () => {
    const ctx = await makeTenant(handle);
    const upper = tenantContext(ctx.tenantId.toUpperCase(), ctx.actor);
    expect(upper.tenantId).toBe(ctx.tenantId);
    const run = await startRun(handle.db, upper, { kind: "test", agent: "test-agent", costCapUsd: 1 });
    expect(await reserveCost(handle.db, ctx, reservation(run.id.toUpperCase(), "upper-run"))).toMatchObject({ ok: true });
    expect(await reserveCost(handle.db, ctx, reservation(run.id, "upper-run"))).toMatchObject({ ok: true, replayed: true });
    // A hand-built context with another spelling is refused instead of taking a different lock.
    await expect(startRun(handle.db, { ...ctx, tenantId: ctx.tenantId.toUpperCase() }, { kind: "test", agent: "test-agent", costCapUsd: 1 })).rejects.toBeInstanceOf(
      TenantRequiredError,
    );
  });

  it("enforces the tenant's monthly cap across runs, categories and concurrent reservations", async () => {
    const tenant = await createTenant(handle.db, testOperator, { name: "Capped tenant", slug: `capped-${Date.now()}`, monthlyCostCapUsd: 1 });
    const ctx = tenantContext(tenant.id, testAgent);
    const first = await startRun(handle.db, ctx, { kind: "test", agent: "test-agent", costCapUsd: 10 });
    const second = await startRun(handle.db, ctx, { kind: "test", agent: "test-agent", costCapUsd: 10 });
    expect(await reserveCost(handle.db, ctx, reservation(first.id, "m-1", 0.4))).toMatchObject({ ok: true });
    expect(
      await reserveCost(handle.db, ctx, { ...reservation(second.id, "m-2", 0.3), category: "send" }),
    ).toMatchObject({ ok: true });
    // 0.3 left: of two simultaneous 0.2 reservations on different runs, exactly one fits.
    const racing = await Promise.all([
      reserveCost(handle.db, ctx, reservation(first.id, "m-3", 0.2)),
      reserveCost(handle.db, ctx, reservation(second.id, "m-4", 0.2)),
    ]);
    expect(racing.filter((result) => result.ok)).toHaveLength(1);
    expect(racing.find((result) => !result.ok)).toMatchObject({ scope: "tenant_month", capUsd: "1.0000", spentUsd: "0.9000" });
  });

  it("closes the call gate once the kill switch is on or the run has stopped", async () => {
    const ctx = await makeTenant(handle);
    const run = await startRun(handle.db, ctx, { kind: "test", agent: "test-agent", costCapUsd: 1 });
    expect(await callGate(handle.db, ctx, { runId: run.id, tool: "test.tool" })).toEqual({ open: true });
    await setKillSwitch(handle.db, ctx, true);
    expect(await callGate(handle.db, ctx, { runId: run.id, tool: "test.tool" })).toEqual({ open: false, scope: "kill_switch" });
    await setKillSwitch(handle.db, asOperator(ctx), false);
    await finishRun(handle.db, ctx, run.id, "halted", "test");
    expect(await callGate(handle.db, ctx, { runId: run.id, tool: "test.tool" })).toEqual({ open: false, scope: "run_not_running" });
  });

  it("rejects a settlement row that points at another tenant's reservation", async () => {
    const a = await makeTenant(handle);
    const b = await makeTenant(handle);
    const runA = await startRun(handle.db, a, { kind: "test", agent: "test-agent", costCapUsd: 1 });
    const booked = await reserveCost(handle.db, a, reservation(runA.id, "cross"));
    if (!booked.ok) throw new Error("setup");
    await expect(
      handle.db.insert(costEntries).values({
        tenantId: b.tenantId,
        agent: "test-agent",
        category: "model",
        tool: "test.tool",
        entryType: "adjustment",
        amountUsd: "-0.1000",
        reservationId: booked.reservationId,
        idempotencyKey: "cross:settle",
        description: "forged",
      }),
    ).rejects.toThrow();
  });

  it("links an event only to a campaign of the same tenant", async () => {
    const a = await makeTenant(handle);
    const b = await makeTenant(handle);
    const profile = await saveContract(handle.db, b, {
      kind: "business_profile",
      data: { name: "Campaign Test Co", businessModel: "b2b", jurisdictions: ["US-CA"] },
    });
    await expect(recordEvent(handle.db, a, { type: "test.linked", campaignId: profile.contractId })).rejects.toBeInstanceOf(ValidationError);
    await expect(recordEvent(handle.db, b, { type: "test.linked", campaignId: profile.contractId })).rejects.toBeInstanceOf(ValidationError);
  });

  it("rejects an event that names another tenant's run", async () => {
    const a = await makeTenant(handle);
    const b = await makeTenant(handle);
    const runB = await startRun(handle.db, b, { kind: "test", agent: "test-agent", costCapUsd: 1 });
    await expect(recordEvent(handle.db, a, { type: "test.linked", runId: runB.id })).rejects.toThrow();
  });
});
