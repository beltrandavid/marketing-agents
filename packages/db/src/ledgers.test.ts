import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { DatabaseHandle } from "./client";
import { schema } from "./index";
import { checkContact, recordConsent, recordSuppression } from "./repositories/consent";
import { reserveCost, startRun } from "./repositories/costs";
import { writeContactPoint, writeOrganization } from "./repositories/entities";
import { listEvents } from "./repositories/events";
import { asOperator, externalSource, makeTenant, openTestDatabase } from "./testing";
import type { TenantContext } from "./tenant-context";

let handle: DatabaseHandle;

/** Drizzle wraps driver errors; the trigger's message is on the cause. */
async function expectAppendOnly(attempt: Promise<unknown>) {
  const error = await attempt.then(
    () => null,
    (problem: Error & { cause?: Error }) => problem,
  );
  expect(error, "the statement should fail").not.toBeNull();
  expect(`${error!.message} ${error!.cause?.message ?? ""}`).toMatch(/append-only/);
}
let ctx: TenantContext;
let contactPointId: string;

beforeAll(async () => {
  handle = openTestDatabase();
  ctx = await makeTenant(handle);
  const org = await writeOrganization(handle.db, ctx, {
    fields: [{ field: "name", value: "Ledger Co", provenance: externalSource("https://ledger.example/") }],
  });
  if (org.outcome !== "created") throw new Error("setup");
  contactPointId = (
    await writeContactPoint(handle.db, ctx, {
      organizationId: org.organizationId,
      channel: "email",
      value: "hello@ledger.example",
      obtainedVia: "published_on_business_site",
      permittedUses: ["marketing"],
      provenance: externalSource("https://ledger.example/contact"),
    })
  ).contactPoint.id;
  await recordConsent(handle.db, asOperator(ctx), contactPointId, {
    action: "grant",
    basis: "implied_conspicuous_publication",
    purpose: "marketing",
    channel: "email",
    jurisdiction: "US-CA",
    evidence: { sourceUrl: "https://ledger.example/contact" },
    effectiveAt: new Date("2026-12-01T00:00:00Z"),
    expiresAt: new Date("2027-06-01T00:00:00Z"),
  });
  const run = await startRun(handle.db, ctx, { kind: "test", agent: "test-agent", costCapUsd: 1 });
  await reserveCost(handle.db, ctx, {
    runId: run.id,
    agent: "test-agent",
    category: "model",
    tool: "test.tool",
    amountUsd: 0.25,
    idempotencyKey: "ledger-test",
    description: "ledger test",
  });
});

afterAll(async () => {
  await handle?.close();
});

describe("msf WI-04-T02: ledgers are append-only", () => {
  const ledgers = [
    ["consent_records", schema.consentRecords],
    ["events", schema.events],
    ["cost_entries", schema.costEntries],
    ["field_provenance", schema.fieldProvenance],
  ] as const;

  it.each(ledgers)("%s rejects UPDATE and DELETE in the database", async (_name, table) => {
    const scope = eq(table.tenantId, ctx.tenantId);
    const [before] = await handle.db.select({ n: sql<number>`count(*)::int` }).from(table).where(scope);
    expect(before!.n).toBeGreaterThan(0);
    await expectAppendOnly(handle.db.execute(sql`UPDATE ${table} SET tenant_id = tenant_id WHERE ${scope}`));
    await expectAppendOnly(handle.db.delete(table).where(scope));
    const [after] = await handle.db.select({ n: sql<number>`count(*)::int` }).from(table).where(scope);
    expect(after!.n).toBe(before!.n);
  });

  it("suppressions and every ledger reject TRUNCATE", async () => {
    await recordSuppression(handle.db, ctx, contactPointId, { reason: "opt_out", evidence: { replyId: "r1" }, effectiveAt: new Date() });
    for (const table of ["consent_records", "suppressions", "events", "cost_entries", "field_provenance"]) {
      await expectAppendOnly(handle.pool.query(`TRUNCATE ${table} CASCADE`));
    }
    await expectAppendOnly(handle.pool.query("UPDATE suppressions SET reason = 'operator'"));
    await expectAppendOnly(handle.pool.query("DELETE FROM suppressions"));
  });

  it("corrections are new rows: an opt-out after a grant stops contact without changing the grant", async () => {
    await recordSuppression(handle.db, ctx, contactPointId, { reason: "opt_out", evidence: { replyId: "r2" }, effectiveAt: new Date() });
    expect(await checkContact(handle.db, ctx, contactPointId, "email", "marketing")).toMatchObject({ allowed: false, reason: "suppressed" });
    const [grant] = await handle.db.select().from(schema.consentRecords).where(eq(schema.consentRecords.tenantId, ctx.tenantId));
    expect(grant).toMatchObject({ action: "grant", basis: "implied_conspicuous_publication" });
    const types = (await listEvents(handle.db, ctx, { subjectId: contactPointId })).map((event) => event.type);
    expect(types).toEqual(expect.arrayContaining(["consent.granted", "contact_point.suppressed"]));
  });

  it("refuses a consent record or suppression dated in the future", async () => {
    const tomorrow = new Date(Date.now() + 86_400_000);
    await expect(
      recordSuppression(handle.db, ctx, contactPointId, { reason: "opt_out", evidence: { replyId: "r3" }, effectiveAt: tomorrow }),
    ).rejects.toThrow(/future/);
    await expect(
      recordConsent(handle.db, asOperator(ctx), contactPointId, {
        action: "revoke",
        purpose: "marketing",
        channel: "email",
        jurisdiction: "US-CA",
        evidence: { replyId: "r4" },
        effectiveAt: tomorrow,
      }),
    ).rejects.toThrow(/future/);
  });

  it("rejects an event type that does not follow object.past_tense_verb", async () => {
    await expect(
      handle.db.insert(schema.events).values({ tenantId: ctx.tenantId, type: "BadType", actorKind: "system", actorId: "x" }),
    ).rejects.toThrow();
  });
});
