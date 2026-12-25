import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "./client";
import { ValidationError, VersionConflictError } from "./errors";
import { saveContract } from "./repositories/contracts";
import {
  addOrganizationFields,
  createLead,
  getOrganization,
  listOpenReviewItems,
  listOrganizations,
  listProvenance,
  resolveOrganizationReview,
  writeContactPoint,
  writeOrganization,
} from "./repositories/entities";
import { checkContact, recordConsent, recordSuppression } from "./repositories/consent";
import { asOperator, externalSource, makeTenant, openTestDatabase } from "./testing";
import type { TenantContext } from "./tenant-context";

let handle: DatabaseHandle;

beforeAll(() => {
  handle = openTestDatabase();
});

afterAll(async () => {
  await handle?.close();
});

const sourced = (url: string, values: Record<string, string>) =>
  Object.entries(values).map(([field, value]) => ({ field, value, provenance: externalSource(url) }));

/** A fresh tenant holding one organization, Harbor Venue LLC at harborvenue.example, so each test stands alone. */
async function harborTenant(): Promise<{ ctx: TenantContext }> {
  const ctx = await makeTenant(handle);
  const result = await writeOrganization(handle.db, ctx, {
    fields: sourced("https://www.harborvenue.example/about", { name: "Harbor Venue LLC", domain: "harborvenue.example" }),
  });
  if (result.outcome !== "created") throw new Error("setup");
  return { ctx };
}

describe("msf WI-03-T03: duplicate organizations merge and keep both sources", () => {

  it("takes the website as the merge key when the domain field holds an email address", async () => {
    const ctx = await makeTenant(handle);
    const first = await writeOrganization(handle.db, ctx, {
      fields: sourced("https://directory.example/cedar", { name: "Cedar Hall", domain: "info@cedarhall.example", website: "https://www.cedarhall.example/" }),
    });
    const second = await writeOrganization(handle.db, ctx, {
      fields: sourced("https://www.cedarhall.example/about", { name: "Cedar Hall Events", website: "https://cedarhall.example/about" }),
    });
    expect(first.outcome).toBe("created");
    expect(second).toEqual({ outcome: "merged", organizationId: (first as { organizationId: string }).organizationId });
  });

  it("merges the same domain from two sources into one organization with both provenance entries", async () => {
    const ctx = await makeTenant(handle);
    const first = await writeOrganization(handle.db, ctx, {
      fields: sourced("https://www.harborvenue.example/about", { name: "Harbor Venue LLC", website: "https://www.HarborVenue.example/about" }),
    });
    const second = await writeOrganization(handle.db, ctx, {
      fields: [
        ...sourced("https://directory.example/harbor", { name: "Harbor Venue", domain: "harborvenue.example" }),
        { field: "category", value: "Wedding venue", provenance: { origin: "model", sources: ["https://directory.example/harbor"], confidence: 0.8, extractorVersion: "test-1" } },
      ],
    });
    expect(first.outcome).toBe("created");
    expect(second).toEqual({ outcome: "merged", organizationId: (first as { organizationId: string }).organizationId });

    const organizations = await listOrganizations(handle.db, ctx);
    expect(organizations).toHaveLength(1);
    const provenance = await listProvenance(handle.db, ctx, "organization", organizations[0]!.id);
    const sources = new Set(provenance.filter((row) => row.origin === "external").map((row) => row.sourceUrl));
    expect(sources).toEqual(new Set(["https://www.harborvenue.example/about", "https://directory.example/harbor"]));
    expect(provenance.find((row) => row.origin === "model")).toMatchObject({ extractorVersion: "test-1", confidence: "0.800" });
    expect(organizations[0]).toMatchObject({ normalizedDomain: "harborvenue.example", name: "Harbor Venue LLC", version: 2 });
  });

  it("sends an ambiguous name-only match to review instead of merging or duplicating", async () => {
    const { ctx } = await harborTenant();
    const result = await writeOrganization(handle.db, ctx, {
      fields: sourced("https://reviews.example/harbor-venue", { name: "Harbor Venue, Inc." }),
    });
    expect(result.outcome).toBe("review");
    expect(await listOrganizations(handle.db, ctx)).toHaveLength(1);
    const [item] = await listOpenReviewItems(handle.db, ctx);
    expect(item).toMatchObject({ reason: "name_only_match", status: "open" });

    // The operator merges it; the candidate's source is kept, not discarded.
    const target = (await listOrganizations(handle.db, ctx))[0]!;
    await resolveOrganizationReview(handle.db, asOperator(ctx), item!.id, { action: "merge", organizationId: target.id });
    const provenance = await listProvenance(handle.db, ctx, "organization", target.id);
    expect(provenance.map((row) => row.sourceUrl)).toContain("https://reviews.example/harbor-venue");
    expect(await listOpenReviewItems(handle.db, ctx)).toHaveLength(0);
    // The merge moves the version even though it added no identity key, so an edit based on the old one is stale.
    expect((await listOrganizations(handle.db, ctx))[0]!.version).toBe(target.version + 1);
    // A second operator acting on the same item afterwards is refused rather than merging twice.
    await expect(
      resolveOrganizationReview(handle.db, asOperator(ctx), item!.id, { action: "merge", organizationId: target.id }),
    ).rejects.toBeInstanceOf(VersionConflictError);
  });

  it("refuses to create an organization whose identity key another one holds", async () => {
    const tenant = await makeTenant(handle);
    const first = await writeOrganization(handle.db, tenant, {
      fields: sourced("https://a.example/", { name: "Seaside Barn", domain: "seaside.example" }),
    });
    const second = await writeOrganization(handle.db, tenant, {
      fields: sourced("https://b.example/", { name: "Hilltop Hall", registryId: "CA-777" }),
    });
    expect([first.outcome, second.outcome]).toEqual(["created", "created"]);
    const conflict = await writeOrganization(handle.db, tenant, {
      fields: sourced("https://c.example/", { name: "Seaside Barn", domain: "seaside.example", registryId: "CA-777" }),
    });
    expect(conflict.outcome).toBe("review");
    const [item] = await listOpenReviewItems(handle.db, tenant);
    await expect(resolveOrganizationReview(handle.db, asOperator(tenant), item!.id, { action: "create" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("refuses to merge a candidate whose key belongs to another organization", async () => {
    const tenant = await makeTenant(handle);
    const a = await writeOrganization(handle.db, tenant, {
      fields: sourced("https://a.example/", { name: "Alpha Venue", domain: "a.example", registryId: "REG-A" }),
    });
    await writeOrganization(handle.db, tenant, { fields: sourced("https://b.example/", { name: "Beta Venue", domain: "b.example" }) });
    const mixed = await writeOrganization(handle.db, tenant, {
      fields: sourced("https://mixed.example/", { name: "Alpha Venue", domain: "b.example", registryId: "REG-A" }),
    });
    expect(mixed.outcome).toBe("review");
    if (a.outcome !== "created") throw new Error("setup");
    const [item] = await listOpenReviewItems(handle.db, tenant);
    await expect(
      resolveOrganizationReview(handle.db, asOperator(tenant), item!.id, { action: "merge", organizationId: a.organizationId }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("keeps a new name, and a registry ID a merge adds, on a record that has no entity type", async () => {
    const tenant = await makeTenant(handle);
    const created = await writeOrganization(handle.db, tenant, { fields: sourced("https://oldmill.example/", { name: "Old Mill", domain: "oldmill.example" }) });
    if (created.outcome !== "created") throw new Error("setup");
    // An edit that touches no attribute still changes the columns it names.
    const renamed = await addOrganizationFields(handle.db, tenant, created.organizationId, {
      fields: sourced("https://oldmill.example/about", { name: "Old Mill Estate", address: "9 Mill Lane" }),
    });
    expect(renamed).toMatchObject({ name: "Old Mill Estate", normalizedName: "old mill estate", address: "9 Mill Lane", version: 2 });
    // A later sighting by domain adds the registry ID, which then matches on its own.
    const merged = await writeOrganization(handle.db, tenant, {
      fields: sourced("https://registry.example/7781", { name: "Old Mill Estate LLC", domain: "oldmill.example", registryId: "CA-7781" }),
    });
    expect(merged).toEqual({ outcome: "merged", organizationId: created.organizationId });
    expect(await getOrganization(handle.db, tenant, created.organizationId)).toMatchObject({ name: "Old Mill Estate", registryId: "CA-7781", version: 3 });
    const byRegistry = await writeOrganization(handle.db, tenant, { fields: sourced("https://registry.example/7781", { name: "OME Holdings", registryId: "CA-7781" }) });
    expect(byRegistry).toEqual({ outcome: "merged", organizationId: created.organizationId });
  });

  it("promotes a newly sourced domain to a merge key", async () => {
    const tenant = await makeTenant(handle);
    const created = await writeOrganization(handle.db, tenant, { fields: sourced("https://a.example/", { name: "Lakeside Lodge" }) });
    if (created.outcome !== "created") throw new Error("setup");
    await addOrganizationFields(handle.db, tenant, created.organizationId, {
      fields: sourced("https://lakeside.example/", { domain: "lakeside.example" }),
    });
    const again = await writeOrganization(handle.db, tenant, {
      fields: sourced("https://dir.example/", { name: "Lakeside Lodge & Events", domain: "lakeside.example" }),
    });
    expect(again).toMatchObject({ outcome: "merged", organizationId: created.organizationId });
  });

  it("accepts an organization id in either letter case", async () => {
    const { ctx } = await harborTenant();
    const target = (await listOrganizations(handle.db, ctx))[0]!;
    const updated = await addOrganizationFields(handle.db, ctx, target.id.toUpperCase(), {
      fields: sourced("https://harborvenue.example/", { domain: "harborvenue.example" }),
    });
    expect(updated.id).toBe(target.id);
  });

  it("does not merge two businesses that share a social-platform host", async () => {
    const ctx = await makeTenant(handle);
    const alpha = await writeOrganization(handle.db, ctx, {
      fields: sourced("https://www.facebook.com/alphaphoto", { name: "Alpha Photo", website: "https://www.facebook.com/alphaphoto" }),
    });
    const beta = await writeOrganization(handle.db, ctx, {
      fields: sourced("https://www.facebook.com/betaflowers", { name: "Beta Flowers", website: "https://www.facebook.com/betaflowers" }),
    });
    expect([alpha.outcome, beta.outcome]).toEqual(["created", "created"]);
    expect((await listOrganizations(handle.db, ctx)).map((row) => row.normalizedDomain)).toEqual([null, null]);
  });

  it("lets only an operator record operator-entered values", async () => {
    const ctx = await makeTenant(handle);
    await expect(
      writeOrganization(handle.db, ctx, { fields: [{ field: "name", value: "Claimed By Agent", provenance: { origin: "operator" } }] }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("rejects a contact value that normalizes to nothing", async () => {
    const { ctx } = await harborTenant();
    const target = (await listOrganizations(handle.db, ctx))[0]!;
    await expect(
      writeContactPoint(handle.db, ctx, {
        organizationId: target.id,
        channel: "phone",
        value: "unknown",
        obtainedVia: "published_on_business_site",
        permittedUses: ["service"],
        provenance: externalSource("https://reviews.example/"),
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("resolves every spelling of one phone number or address to one contact point, so one opt-out covers them all", async () => {
    const { ctx } = await harborTenant();
    const target = (await listOrganizations(handle.db, ctx))[0]!;
    const write = (channel: "phone" | "email", value: string, region?: string) =>
      writeContactPoint(handle.db, ctx, {
        organizationId: target.id,
        channel,
        value,
        region,
        obtainedVia: "published_on_business_site",
        permittedUses: ["marketing"],
        provenance: externalSource("https://reviews.example/"),
      });
    const first = await write("phone", "+1 (555) 123-4567");
    for (const spelling of ["555-123-4567", "1-555-123-4567", "555.123.4567 ext 9"]) {
      expect(await write("phone", spelling, "US")).toMatchObject({ created: false, contactPoint: { id: first.contactPoint.id } });
    }
    await expect(write("phone", "555-123-4567")).rejects.toThrow(/country code or a region/);

    const email = await write("email", "jo@harbor.example");
    expect(await write("email", "Jo <JO@harbor.example>")).toMatchObject({ created: false, contactPoint: { id: email.contactPoint.id } });
    await expect(write("email", "not an address")).rejects.toBeInstanceOf(ValidationError);

    const pointId = first.contactPoint.id;
    await recordConsent(handle.db, asOperator(ctx), pointId, {
      action: "grant",
      basis: "express_consent",
      purpose: "marketing",
      channel: "phone",
      jurisdiction: "US-CA",
      evidence: { formId: "f1" },
      effectiveAt: new Date(Date.now() - 60_000),
    });
    expect((await checkContact(handle.db, ctx, pointId, "phone", "marketing")).allowed).toBe(true);
    await recordSuppression(handle.db, ctx, pointId, { reason: "opt_out", evidence: { call: "c1" }, effectiveAt: new Date() });
    const again = await write("phone", "555.123.4567", "US");
    expect(await checkContact(handle.db, ctx, again.contactPoint.id, "phone", "marketing")).toMatchObject({ allowed: false, reason: "suppressed" });
  });

  it("only links a lead to an audience spec of the same tenant", async () => {
    const { ctx } = await harborTenant();
    const target = (await listOrganizations(handle.db, ctx))[0]!;
    const profile = await saveContract(handle.db, ctx, {
      kind: "business_profile",
      data: { name: "Lead Test Co", businessModel: "b2b", jurisdictions: ["US-CA"] },
    });
    await expect(createLead(handle.db, ctx, { audienceSpecId: profile.contractId, organizationId: target.id })).rejects.toBeInstanceOf(
      ValidationError,
    );
  });

  it("sends conflicting identity keys to review", async () => {
    const { ctx } = await harborTenant();
    const other = await writeOrganization(handle.db, ctx, {
      fields: sourced("https://registry.example/123", { name: "Cliffside Hall", registryId: "CA-123" }),
    });
    expect(other.outcome).toBe("created");
    const conflict = await writeOrganization(handle.db, ctx, {
      fields: sourced("https://mixed.example/", { name: "Harbor Venue", domain: "harborvenue.example", registryId: "CA-123" }),
    });
    expect(conflict).toMatchObject({ outcome: "review" });
    expect(await listOrganizations(handle.db, ctx)).toHaveLength(2);
  });

  it("rejects a write without provenance and resolves the same contact point to one record", async () => {
    const { ctx } = await harborTenant();
    await expect(writeOrganization(handle.db, ctx, { fields: [{ field: "name", value: "No Source" }] })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(
      writeOrganization(handle.db, ctx, {
        fields: [{ field: "name", value: "Bad hash", provenance: { origin: "external", sourceUrl: "https://x.example/", retrievedAt: new Date(), snapshotHash: "nope" } }],
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    const target = (await listOrganizations(handle.db, ctx)).find((row) => row.normalizedDomain === "harborvenue.example")!;
    const input = {
      organizationId: target.id,
      channel: "email" as const,
      obtainedVia: "published_on_business_site",
      permittedUses: ["marketing" as const],
    };
    const first = await writeContactPoint(handle.db, ctx, { ...input, value: "Events@HarborVenue.example", provenance: externalSource("https://harborvenue.example/contact") });
    const second = await writeContactPoint(handle.db, ctx, { ...input, value: "events@harborvenue.example ", provenance: externalSource("https://directory.example/harbor") });
    expect(second).toMatchObject({ created: false, contactPoint: { id: first.contactPoint.id } });
    expect(await listProvenance(handle.db, ctx, "contact_point", first.contactPoint.id)).toHaveLength(2);
    expect((await getOrganization(handle.db, ctx, target.id)).id).toBe(target.id);
  });
});
