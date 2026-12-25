import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "./client";
import { AccessRefusedError, TenantRequiredError } from "./errors";
import { approveContract, exportContract, getContract, listContracts, saveContract } from "./repositories/contracts";
import { checkContact, loadConsentState, recordConsent, recordSuppression } from "./repositories/consent";
import { finishRun, getRun, listRuns, reserveCost, settleCost, startRun } from "./repositories/costs";
import {
  addOrganizationFields,
  createLead,
  createPerson,
  getContactPoint,
  getLead,
  getOrganization,
  getPerson,
  listOpenReviewItems,
  listOrganizations,
  listProvenance,
  resolveOrganizationReview,
  setLeadStage,
  writeContactPoint,
  writeOrganization,
} from "./repositories/entities";
import { listEvents } from "./repositories/events";
import { schema } from "./index";
import { asOperator, externalSource, makeTenant, openTestDatabase } from "./testing";
import type { TenantContext } from "./tenant-context";
import { and, eq } from "drizzle-orm";

const businessProfile = {
  name: "Example Studio",
  businessModel: "b2c",
  jurisdictions: ["US-CA"],
};

let handle: DatabaseHandle;
let tenantA: TenantContext;
let tenantB: TenantContext;
const b: Record<string, string> = {};

beforeAll(async () => {
  handle = openTestDatabase();
  tenantA = await makeTenant(handle);
  tenantB = await makeTenant(handle);
  const { db } = handle;
  const org = await writeOrganization(db, tenantB, {
    fields: [
      { field: "name", value: "Tenant B Venue", provenance: externalSource("https://b-venue.example/") },
      { field: "domain", value: "b-venue.example", provenance: externalSource("https://b-venue.example/") },
    ],
  });
  if (org.outcome !== "created") throw new Error("setup");
  b.organization = org.organizationId;
  b.contract = (await saveContract(db, tenantB, { kind: "business_profile", data: businessProfile })).contractId;
  b.audience = (
    await saveContract(db, tenantB, {
      kind: "audience_spec",
      data: {
        name: "B venues",
        kind: "organization",
        businessProfileId: b.contract,
        geography: { regions: ["US-CA"] },
        allowedChannels: ["email"],
        volume: { targetCount: 10 },
      },
    })
  ).contractId;
  b.person = (
    await createPerson(db, tenantB, {
      organizationId: b.organization,
      fields: [{ field: "fullName", value: "Pat Planner", provenance: externalSource("https://b-venue.example/team") }],
    })
  ).id;
  b.contactPoint = (
    await writeContactPoint(db, tenantB, {
      organizationId: b.organization,
      channel: "email",
      value: "events@b-venue.example",
      obtainedVia: "published_on_business_site",
      permittedUses: ["marketing"],
      provenance: externalSource("https://b-venue.example/contact"),
    })
  ).contactPoint.id;
  b.lead = (await createLead(db, tenantB, { audienceSpecId: b.audience, organizationId: b.organization })).id;
  b.run = (await startRun(db, tenantB, { kind: "test", agent: "test-agent", costCapUsd: 1 })).id;
  const reservation = await reserveCost(db, tenantB, {
    runId: b.run,
    agent: "test-agent",
    category: "model",
    tool: "test.tool",
    amountUsd: 0.1,
    idempotencyKey: "isolation-setup",
    description: "setup",
  });
  if (!reservation.ok) throw new Error("setup");
  b.reservation = reservation.reservationId;
  await writeOrganization(db, tenantB, {
    fields: [{ field: "name", value: "Tenant B Venue", provenance: externalSource("https://directory.example/b") }],
  });
  b.reviewItem = (await listOpenReviewItems(db, tenantB))[0]!.id;
});

afterAll(async () => {
  await handle?.close();
});

describe("msf WI-03-T01: cross-tenant access is refused", () => {
  const source = () => externalSource("https://a.example/");

  // Every tenant-owned repository function that addresses a record by id, called with tenant A's context on tenant B's record.
  const attempts: Array<[string, () => Promise<unknown>]> = [
    ["getOrganization", () => getOrganization(handle.db, tenantA, b.organization!)],
    [
      "addOrganizationFields",
      () => addOrganizationFields(handle.db, tenantA, b.organization!, { fields: [{ field: "name", value: "Hijacked", provenance: source() }] }),
    ],
    ["getContract", () => getContract(handle.db, tenantA, b.contract!)],
    ["saveContract", () => saveContract(handle.db, tenantA, { kind: "business_profile", contractId: b.contract!, data: businessProfile })],
    ["approveContract", () => approveContract(handle.db, asOperator(tenantA), b.contract!, 1)],
    ["exportContract", () => exportContract(handle.db, tenantA, b.contract!)],
    ["getPerson", () => getPerson(handle.db, tenantA, b.person!)],
    [
      "createPerson",
      () =>
        createPerson(handle.db, tenantA, {
          organizationId: b.organization!,
          fields: [{ field: "fullName", value: "X", provenance: source() }],
        }),
    ],
    ["getContactPoint", () => getContactPoint(handle.db, tenantA, b.contactPoint!)],
    [
      "writeContactPoint",
      () =>
        writeContactPoint(handle.db, tenantA, {
          organizationId: b.organization!,
          channel: "email",
          value: "x@a.example",
          obtainedVia: "operator_entered",
          permittedUses: ["marketing"],
          provenance: source(),
        }),
    ],
    [
      "recordConsent",
      () =>
        recordConsent(handle.db, asOperator(tenantA), b.contactPoint!, {
          action: "grant",
          basis: "express_consent",
          purpose: "marketing",
          channel: "email",
          jurisdiction: "US-CA",
          evidence: { note: "forged" },
          effectiveAt: new Date(),
        }),
    ],
    [
      "recordSuppression",
      () => recordSuppression(handle.db, tenantA, b.contactPoint!, { reason: "operator", evidence: { note: "x" }, effectiveAt: new Date() }),
    ],
    ["loadConsentState", () => loadConsentState(handle.db, tenantA, b.contactPoint!)],
    ["checkContact", () => checkContact(handle.db, tenantA, b.contactPoint!, "email", "marketing")],
    ["getLead", () => getLead(handle.db, tenantA, b.lead!)],
    ["setLeadStage", () => setLeadStage(handle.db, tenantA, b.lead!, { stage: "contacted", expectedVersion: 1 })],
    ["createLead", () => createLead(handle.db, tenantA, { audienceSpecId: b.audience!, organizationId: b.organization! })],
    ["getRun", () => getRun(handle.db, tenantA, b.run!)],
    ["finishRun", () => finishRun(handle.db, tenantA, b.run!, "halted")],
    [
      "reserveCost",
      () =>
        reserveCost(handle.db, tenantA, {
          runId: b.run!,
          agent: "x",
          category: "model",
          tool: "test.tool",
          amountUsd: 0.1,
          idempotencyKey: "cross-tenant",
          description: "x",
        }),
    ],
    ["settleCost", () => settleCost(handle.db, tenantA, b.reservation!, 0.1)],
    ["resolveOrganizationReview", () => resolveOrganizationReview(handle.db, asOperator(tenantA), b.reviewItem!, { action: "reject" })],
  ];

  it.each(attempts)("%s refuses tenant B's record and logs the refusal", async (_operation, attempt) => {
    const before = (await listEvents(handle.db, tenantA, { type: "access.refused", limit: 500 })).length;
    await expect(attempt()).rejects.toBeInstanceOf(AccessRefusedError);
    const refusals = await listEvents(handle.db, tenantA, { type: "access.refused", limit: 500 });
    expect(refusals.length).toBe(before + 1);
    expect(Object.values(b)).toContain(refusals[0]!.subjectId);
  });

  it("leaves tenant B's records unchanged", async () => {
    const { db } = handle;
    const org = await getOrganization(db, tenantB, b.organization!);
    expect(org).toMatchObject({ name: "Tenant B Venue", version: 1 });
    expect((await getContract(db, tenantB, b.contract!)).version).toBe(1);
    expect((await getContract(db, tenantB, b.contract!)).approvedAt).toBeNull();
    expect((await getLead(db, tenantB, b.lead!)).stage).toBe("new");
    expect((await getRun(db, tenantB, b.run!)).status).toBe("running");
    expect((await loadConsentState(db, tenantB, b.contactPoint!)).consents).toHaveLength(0);
    expect((await listOpenReviewItems(db, tenantB)).map((item) => item.id)).toContain(b.reviewItem);
    expect(await listProvenance(db, tenantB, "organization", b.organization!)).toHaveLength(2);
    const people = await db.select().from(schema.people).where(eq(schema.people.tenantId, tenantA.tenantId));
    expect(people).toHaveLength(0);
  });

  it("lists only the caller's own records", async () => {
    const { db } = handle;
    expect(await listOrganizations(db, tenantA)).toHaveLength(0);
    expect(await listContracts(db, tenantA)).toHaveLength(0);
    expect(await listRuns(db, tenantA)).toHaveLength(0);
    expect(await listOpenReviewItems(db, tenantA)).toHaveLength(0);
    expect(await listProvenance(db, tenantA, "organization", b.organization!)).toHaveLength(0);
    const leakedEvents = await listEvents(db, tenantA, { subjectId: b.organization! });
    expect(leakedEvents.every((event) => event.tenantId === tenantA.tenantId)).toBe(true);
  });

  it("refuses a call with no tenant before touching the database", async () => {
    const noTenant = { tenantId: "", actor: tenantA.actor } as TenantContext;
    await expect(getOrganization(handle.db, noTenant, b.organization!)).rejects.toBeInstanceOf(TenantRequiredError);
    await expect(listOrganizations(handle.db, null as unknown as TenantContext)).rejects.toBeInstanceOf(TenantRequiredError);
  });

  it("cannot link a record to another tenant's parent, even below the data-access layer", async () => {
    await expect(
      handle.db.insert(schema.people).values({
        tenantId: tenantA.tenantId,
        organizationId: b.organization!,
        fullName: "Cross link",
        normalizedName: "cross link",
        matchKey: "c link",
        createdBy: "test",
      }),
    ).rejects.toThrow();
    const rows = await handle.db
      .select()
      .from(schema.people)
      .where(and(eq(schema.people.tenantId, tenantA.tenantId), eq(schema.people.fullName, "Cross link")));
    expect(rows).toHaveLength(0);
  });
});
