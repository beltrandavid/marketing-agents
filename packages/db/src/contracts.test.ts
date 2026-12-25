import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "./client";
import { OperatorRequiredError, ValidationError, VersionConflictError } from "./errors";
import { approveContract, exportContract, getContract, importContract, listContracts, saveContract } from "./repositories/contracts";
import { listEvents } from "./repositories/events";
import { asOperator, makeTenant, openTestDatabase, testOperator } from "./testing";
import type { TenantContext } from "./tenant-context";

let handle: DatabaseHandle;
let ctx: TenantContext;
let profileId: string;
let offerId: string;

const audienceSpec = (overrides: Record<string, unknown> = {}) => ({
  name: "Wedding venues in Orange County",
  kind: "partner",
  businessProfileId: profileId,
  geography: { regions: ["Orange County, CA"] },
  allowedChannels: ["email"],
  fitRubric: [{ criterion: "Hosts weddings", weight: 0.6 }],
  volume: { targetCount: 50 },
  offerIds: [offerId],
  ...overrides,
});

beforeAll(async () => {
  handle = openTestDatabase();
  ctx = await makeTenant(handle);
  profileId = (
    await saveContract(handle.db, ctx, {
      kind: "business_profile",
      data: { name: "Example Photography", businessModel: "b2c", jurisdictions: ["US-CA"] },
    })
  ).contractId;
  offerId = (
    await saveContract(handle.db, ctx, {
      kind: "offer",
      data: {
        name: "Venue referral partnership",
        businessProfileId: profileId,
        valueProposition: "Photos of your venue for your marketing",
        callToAction: "Reply to set up a call",
      },
    })
  ).contractId;
});

afterAll(async () => {
  await handle?.close();
});

describe("msf WI-03-T02: contracts round-trip and reject bad references", () => {
  it("exports, imports into another tenant, and exports byte-identical JSON", async () => {
    const saved = await saveContract(handle.db, ctx, { kind: "audience_spec", data: audienceSpec() });
    const exported = await exportContract(handle.db, ctx, saved.contractId);

    const other = await makeTenant(handle);
    // References must exist in the importing tenant too, so bring the profile and offer first.
    await importContract(handle.db, other, await exportContract(handle.db, ctx, profileId));
    await importContract(handle.db, other, await exportContract(handle.db, ctx, offerId));
    const imported = await importContract(handle.db, other, exported);
    expect(imported).toMatchObject({ contractId: saved.contractId, version: 1, kind: "audience_spec" });
    expect(await exportContract(handle.db, other, saved.contractId)).toBe(exported);

    // Importing the same version again is a no-op; a changed body under that version is refused.
    await importContract(handle.db, other, exported);
    const tampered = exported.replace("Wedding venues", "Tampered venues");
    await expect(importContract(handle.db, other, tampered)).rejects.toBeInstanceOf(VersionConflictError);
  });

  it("rejects an AudienceSpec that references a missing Offer, with a field error, and stores nothing", async () => {
    const before = await listContracts(handle.db, ctx, "audience_spec");
    const missing = randomUUID();
    const attempt = saveContract(handle.db, ctx, { kind: "audience_spec", data: audienceSpec({ offerIds: [offerId, missing] }) });
    await expect(attempt).rejects.toBeInstanceOf(ValidationError);
    await attempt.catch((error: ValidationError) => {
      expect(error.fieldErrors).toEqual([{ path: "offerIds.1", message: "No offer with this id in this tenant" }]);
    });
    expect(await listContracts(handle.db, ctx, "audience_spec")).toHaveLength(before.length);
  });

  it("rejects invalid data with field-level errors and leaves the stored version unchanged", async () => {
    const saved = await saveContract(handle.db, ctx, { kind: "audience_spec", data: audienceSpec() });
    const attempt = saveContract(handle.db, ctx, {
      kind: "audience_spec",
      contractId: saved.contractId,
      data: audienceSpec({ kind: "martian", volume: { targetCount: 0 } }),
    });
    await expect(attempt).rejects.toBeInstanceOf(ValidationError);
    await attempt.catch((error: ValidationError) => {
      expect(error.fieldErrors.map((fieldError) => fieldError.path).sort()).toEqual(["kind", "volume.targetCount"]);
    });
    expect((await getContract(handle.db, ctx, saved.contractId)).version).toBe(1);
  });

  it("refuses a reference to a contract of the wrong kind", async () => {
    await expect(
      saveContract(handle.db, ctx, { kind: "audience_spec", data: audienceSpec({ offerIds: [profileId] }) }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("accepts ids in either letter case and keeps versions inside the database range", async () => {
    const saved = await saveContract(handle.db, ctx, {
      kind: "audience_spec",
      data: audienceSpec({ businessProfileId: profileId.toUpperCase(), offerIds: [offerId.toUpperCase()] }),
    });
    expect((await approveContract(handle.db, asOperator(ctx), saved.contractId.toUpperCase(), 1)).contractId).toBe(saved.contractId);
    // Other spellings Postgres accepts (no hyphens) would take a different lock key, so they are refused.
    await expect(getContract(handle.db, ctx, saved.contractId.replaceAll("-", ""))).rejects.toBeInstanceOf(ValidationError);
    const envelope = JSON.parse(await exportContract(handle.db, ctx, saved.contractId)) as Record<string, unknown>;
    const other = await makeTenant(handle);
    await expect(importContract(handle.db, other, JSON.stringify({ ...envelope, version: 2_147_483_648 }))).rejects.toBeInstanceOf(
      ValidationError,
    );
  });

  it("versions every save, refuses stale edits, and approves only the latest version", async () => {
    const first = await saveContract(handle.db, ctx, { kind: "audience_spec", data: audienceSpec() });
    const second = await saveContract(handle.db, ctx, {
      kind: "audience_spec",
      contractId: first.contractId,
      expectedVersion: 1,
      data: audienceSpec({ name: "Wedding venues in LA and OC" }),
    });
    expect(second.version).toBe(2);
    await expect(
      saveContract(handle.db, ctx, { kind: "audience_spec", contractId: first.contractId, expectedVersion: 1, data: audienceSpec() }),
    ).rejects.toBeInstanceOf(VersionConflictError);
    await expect(approveContract(handle.db, asOperator(ctx), first.contractId, 1)).rejects.toBeInstanceOf(VersionConflictError);
    const approved = await approveContract(handle.db, asOperator(ctx), first.contractId, 2);
    expect(approved.approvedBy).toBe(`operator:${testOperator.id}`);
    // Approval is a person's decision: an agent can draft a contract but not approve it.
    const draft = await saveContract(handle.db, ctx, {
      kind: "business_profile",
      data: { name: "Agent draft", businessModel: "b2b", jurisdictions: ["US-CA"] },
    });
    await expect(approveContract(handle.db, ctx, draft.contractId, 1)).rejects.toBeInstanceOf(OperatorRequiredError);
    expect((await getContract(handle.db, ctx, first.contractId, 1)).approvedAt).toBeNull();
    const events = await listEvents(handle.db, ctx, { subjectId: first.contractId });
    expect(events.map((event) => event.type).sort()).toEqual(["contract.approved", "contract.saved", "contract.saved"]);
  });
});
