import { EntityTypeRegistry } from "@marketing-agents/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "./client";
import { AccessRefusedError, ValidationError } from "./errors";
import { approveContract, saveContract } from "./repositories/contracts";
import { recordRole } from "./repositories/employments";
import { addOrganizationFields, createPerson, getOrganization, listOpenReviewItems, listProvenance, resolveOrganizationReview, writeOrganization } from "./repositories/entities";
import { getEntityType, previewEntitySchema } from "./repositories/entity-types";
import { listEvents } from "./repositories/events";
import { asOperator, externalSource, makeTenant, openTestDatabase } from "./testing";
import type { TenantContext } from "./tenant-context";

let handle: DatabaseHandle;

beforeAll(() => {
  handle = openTestDatabase();
});

afterAll(async () => {
  await handle?.close();
});

const business = (version: number, extra: unknown[] = []) => ({
  key: "weddings.business",
  version,
  entity: "organization",
  label: "Wedding business",
  fields: [{ key: "priceTier", type: "enum", label: "Price tier", values: ["budget", "mid", "premium", "luxury"] }, ...extra],
});
const venue = (version: number, parent: number, extra: unknown[] = []) => ({
  key: "weddings.venue",
  version,
  parent: `weddings.business@${parent}`,
  entity: "organization",
  label: "Wedding venue",
  fields: [
    { key: "guestCapacity", type: "number", label: "Guest capacity" },
    { key: "licenseNumber", type: "text", label: "License number", evidenceRequired: true },
    ...extra,
  ],
});
const role = (name: string, decisionRole = "decision_maker") => ({ name, titles: [], function: "sales", seniority: "manager", decisionRole });
const retailer = (version: number, roles: string[]) => ({
  key: "automotive.retailer",
  version,
  entity: "organization",
  label: "Vehicle retailer",
  roles: roles.map((name) => role(name)),
});

/** What is published at first, and what is published once the industry layers move on. */
const published = [business(1), venue(1, 1), retailer(1, ["General Manager", "Internet Sales Manager"])];
const before = new EntityTypeRegistry(published);
const after = new EntityTypeRegistry([
  ...published,
  business(2, [{ key: "bookingLeadMonths", type: "number", label: "Booking lead time in months" }]),
  venue(2, 2, [{ key: "ceremonySite", type: "boolean", label: "Hosts ceremonies", required: true }]),
  retailer(2, ["General Manager", "Digital Sales Lead"]),
  retailer(3, ["General Manager", "Internet Sales Manager", "Digital Sales Lead"]),
]);

const from = (url: string, values: Record<string, unknown>) =>
  Object.entries(values).map(([field, value]) => ({ field, value, provenance: externalSource(url) }));

/** Save a tenant layer and approve it, which makes it the tenant's active version of the type. */
async function pin(ctx: TenantContext, registry: EntityTypeRegistry, data: Record<string, unknown>, contractId?: string) {
  const saved = await saveContract(handle.db, ctx, { kind: "entity_schema", contractId, data: { name: "Our type", ...data } }, registry);
  await approveContract(handle.db, asOperator(ctx), saved.contractId, saved.version, { registry });
  return saved;
}

/** Fields an operator typed in by hand. */
const typedIn = (values: Record<string, unknown>) =>
  Object.entries(values).map(([field, value]) => ({ field, value, provenance: { origin: "operator" as const } }));

const fieldErrors = async (attempt: Promise<unknown>) => {
  const error = await attempt.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(ValidationError);
  return (error as ValidationError).fieldErrors;
};

describe("msf WI-23-T03: attribute writes are validated, sourced, and tenant-scoped", () => {
  it("stores a valid attribute with its source and rejects unknown, mistyped and sourceless ones", async () => {
    const first = await makeTenant(handle);
    const second = await makeTenant(handle);
    await pin(first, after, { entityType: "weddings.venue", industryVersion: 1 });
    await pin(second, after, { entityType: "weddings.venue", industryVersion: 2 });

    const url = "https://www.harborvenue.example/weddings";
    const written = await writeOrganization(
      handle.db,
      first,
      { entityType: "weddings.venue", fields: from(url, { name: "Harbor Venue", domain: "harborvenue.example", "attributes.guestCapacity": 180 }) },
      after,
    );
    if (written.outcome !== "created") throw new Error("setup");
    const stored = await getOrganization(handle.db, first, written.organizationId);
    expect(stored).toMatchObject({ entityType: "weddings.venue", attributes: { guestCapacity: 180 } });
    const provenance = await listProvenance(handle.db, first, "organization", stored.id);
    expect(provenance.find((row) => row.field === "attributes.guestCapacity")).toMatchObject({ value: 180, origin: "external", sourceUrl: url });

    const attempt = (fields: unknown, ctx = first) =>
      fieldErrors(writeOrganization(handle.db, ctx, { entityType: "weddings.venue", fields }, after));
    // Unknown to this tenant's pinned version, though the other tenant's version has it.
    expect(await attempt(from(url, { name: "Cliff House", "attributes.ceremonySite": true }))).toEqual([
      { path: "attributes.ceremonySite", message: "weddings.venue has no field ceremonySite" },
    ]);
    expect(await attempt(from(url, { name: "Cliff House", "attributes.guestCapacity": "about 200" }))).toEqual([
      { path: "attributes.guestCapacity", message: expect.any(String) },
    ]);
    // No source at all.
    expect(await attempt([...from(url, { name: "Cliff House" }), { field: "attributes.guestCapacity", value: 200 }])).toEqual([
      { path: "fields.1.provenance", message: expect.any(String) },
    ]);
    // A field the layer marks as needing evidence cannot rest on an operator's own entry.
    expect(
      await fieldErrors(
        addOrganizationFields(handle.db, asOperator(first), stored.id, { fields: [{ field: "attributes.licenseNumber", value: "ABC-1", provenance: { origin: "operator" as const } }] }, after),
      ),
    ).toEqual([{ path: "attributes.licenseNumber", message: "This field needs a cited source" }]);
    // An attribute needs a type to be checked against.
    expect(await fieldErrors(writeOrganization(handle.db, first, { fields: from(url, { name: "Cliff House", "attributes.guestCapacity": 200 }) }, after))).toEqual([
      { path: "entityType", message: "attributes.guestCapacity needs an entity type" },
    ]);
    expect(await getOrganization(handle.db, first, stored.id)).toMatchObject({ attributes: { guestCapacity: 180 }, version: stored.version });

    // The second tenant's version requires ceremonySite, and accepts it.
    expect(await attempt(from(url, { name: "Harbor Venue", "attributes.guestCapacity": 180 }), second)).toEqual([
      { path: "attributes.ceremonySite", message: "weddings.venue needs this field" },
    ]);
    const other = await writeOrganization(
      handle.db,
      second,
      { entityType: "weddings.venue", fields: from(url, { name: "Harbor Venue", "attributes.ceremonySite": true, "attributes.bookingLeadMonths": 12 }) },
      after,
    );
    expect(other.outcome).toBe("created");

    // Neither tenant reads the other's record, and each resolves its own version.
    await expect(getOrganization(handle.db, second, stored.id)).rejects.toBeInstanceOf(AccessRefusedError);
    expect((await getEntityType(handle.db, first, "weddings.venue", after))!.version).toBe(1);
    expect((await getEntityType(handle.db, second, "weddings.venue", after))!.version).toBe(2);
    expect(await getEntityType(handle.db, first, "automotive.retailer", after)).toBeNull();
  });

  it("keeps one entity type per tenant and key, and applies nothing until a version is approved", async () => {
    const ctx = await makeTenant(handle);
    const draft = await saveContract(handle.db, ctx, { kind: "entity_schema", data: { name: "Venues", entityType: "weddings.venue", industryVersion: 1 } }, before);
    const url = "https://www.harborvenue.example/weddings";
    const write = () => writeOrganization(handle.db, ctx, { entityType: "weddings.venue", fields: from(url, { name: "Harbor Venue", "attributes.guestCapacity": 180 }) }, before);
    expect(await fieldErrors(write())).toEqual([{ path: "entityType", message: "This tenant has no approved entity type for weddings.venue" }]);
    expect(
      await fieldErrors(saveContract(handle.db, ctx, { kind: "entity_schema", data: { name: "Venues again", entityType: "weddings.venue", industryVersion: 1 } }, before)),
    ).toEqual([{ path: "entityType", message: "This tenant already has an entity type for weddings.venue; edit that one" }]);
    expect(
      await fieldErrors(
        saveContract(handle.db, ctx, { kind: "entity_schema", contractId: draft.contractId, data: { name: "Dealers", entityType: "automotive.retailer", industryVersion: 1 } }, before),
      ),
    ).toEqual([{ path: "entityType", message: expect.stringMatching(/^This contract is for weddings\.venue/) }]);
    expect(
      await fieldErrors(saveContract(handle.db, ctx, { kind: "entity_schema", data: { name: "Planners", entityType: "weddings.planner", industryVersion: 1 } }, before)),
    ).toEqual([{ path: "industryVersion", message: "There is no entity type weddings.planner@1" }]);
    await approveContract(handle.db, asOperator(ctx), draft.contractId, 1, { registry: before });
    expect((await write()).outcome).toBe("created");
  });
});

describe("msf WI-23-T07: a record moves to a more specific type only by an operator's decision", () => {
  it("merges a less precise sighting, queues a more precise one, and moves the record when an operator merges it", async () => {
    const ctx = await makeTenant(handle);
    await pin(ctx, before, { entityType: "weddings.business", industryVersion: 1 });
    await pin(ctx, before, { entityType: "weddings.venue", industryVersion: 1, requireFields: ["guestCapacity"] });
    const url = "https://www.cliffhouse.example/";
    const sighting = (entityType: string, values: Record<string, unknown>, page = url) =>
      writeOrganization(handle.db, ctx, { entityType, fields: from(page, { name: "Cliff House", domain: "cliffhouse.example", ...values }) }, before);

    const first = await sighting("weddings.business", { "attributes.priceTier": "premium" });
    if (first.outcome !== "created") throw new Error("setup");
    const id = first.organizationId;
    // Seen later as a venue: the more specific type is not applied on a source's word alone.
    const precise = await sighting("weddings.venue", { "attributes.guestCapacity": 220 }, "https://directory.example/cliff-house");
    expect(precise).toMatchObject({ outcome: "review" });
    expect(await getOrganization(handle.db, ctx, id)).toMatchObject({ entityType: "weddings.business", attributes: { priceTier: "premium" } });
    // Nor on an agent's edit.
    const edit = { entityType: "weddings.venue", fields: from(url, { "attributes.guestCapacity": 220 }) };
    expect(await fieldErrors(addOrganizationFields(handle.db, ctx, id, edit, before))).toEqual([
      { path: "entityType", message: "This record is already a weddings.business" },
    ]);

    // The operator merges the queued venue: the record becomes a venue and keeps what it had as a business.
    const [item] = await listOpenReviewItems(handle.db, ctx);
    expect(item).toMatchObject({ reason: "conflicting_entity_type", matchedIds: [id] });
    await resolveOrganizationReview(handle.db, asOperator(ctx), item!.id, { action: "merge", organizationId: id }, before);
    expect(await getOrganization(handle.db, ctx, id)).toMatchObject({ entityType: "weddings.venue", attributes: { priceTier: "premium", guestCapacity: 220 } });

    // From then on both kinds of sighting are the same record, and it stays a venue.
    expect(await sighting("weddings.venue", { "attributes.guestCapacity": 240 })).toEqual({ outcome: "merged", organizationId: id });
    expect(await sighting("weddings.business", {})).toEqual({ outcome: "merged", organizationId: id });
    expect(await listOpenReviewItems(handle.db, ctx)).toHaveLength(0);
    expect(await getOrganization(handle.db, ctx, id)).toMatchObject({ entityType: "weddings.venue", attributes: { guestCapacity: 220 } });
    // It cannot be moved back, or sideways to a type that does not inherit from its own.
    expect(await fieldErrors(addOrganizationFields(handle.db, asOperator(ctx), id, { entityType: "automotive.retailer", fields: typedIn({ address: "1 Cliff Road" }) }, before))).toEqual([
      { path: "entityType", message: "This record is already a weddings.venue" },
    ]);
  });

  it("applies what the stored type can hold from a less precise sighting, and keeps an edit of a typed record's name", async () => {
    const ctx = await makeTenant(handle);
    // The tenant adds a field to its business layer only; its venue layer does not have it.
    await pin(ctx, before, { entityType: "weddings.business", industryVersion: 1, addFields: [{ key: "territory", type: "text", label: "Territory" }] });
    await pin(ctx, before, { entityType: "weddings.venue", industryVersion: 1 });
    const url = "https://www.glasshouse.example/";
    const created = await writeOrganization(handle.db, ctx, { entityType: "weddings.venue", fields: from(url, { name: "Glass House", domain: "glasshouse.example", "attributes.guestCapacity": 180 }) }, before);
    if (created.outcome !== "created") throw new Error("setup");
    const id = created.organizationId;
    // Seen as a business with a territory and a price tier: the venue takes the price tier, and the territory,
    // which a venue has no field for, stays as a sourced value only.
    const directory = "https://directory.example/glass-house";
    const general = await writeOrganization(
      handle.db,
      ctx,
      { entityType: "weddings.business", fields: from(directory, { name: "Glass House", domain: "glasshouse.example", "attributes.territory": "North coast", "attributes.priceTier": "luxury" }) },
      before,
    );
    expect(general).toEqual({ outcome: "merged", organizationId: id });
    expect(await getOrganization(handle.db, ctx, id)).toMatchObject({ entityType: "weddings.venue", attributes: { guestCapacity: 180, priceTier: "luxury" } });
    expect((await getOrganization(handle.db, ctx, id)).attributes).not.toHaveProperty("territory");
    expect((await listProvenance(handle.db, ctx, "organization", id)).filter((row) => row.field === "attributes.territory")).toHaveLength(1);
    // A value the business type itself refuses is still an error, and a direct edit is still checked whole.
    const mistyped = { entityType: "weddings.business", fields: from(directory, { name: "Glass House", domain: "glasshouse.example", "attributes.priceTier": "palatial" }) };
    expect((await fieldErrors(writeOrganization(handle.db, ctx, mistyped, before))).map((error) => error.path)).toEqual(["attributes.priceTier"]);
    expect((await fieldErrors(addOrganizationFields(handle.db, ctx, id, { fields: from(directory, { "attributes.territory": "North coast" }) }, before))).map((error) => error.path)).toEqual([
      "attributes.territory",
    ]);
    // An edit that names no attribute changes the columns it names.
    expect(await addOrganizationFields(handle.db, ctx, id, { fields: from(url, { name: "The Glass House" }) }, before)).toMatchObject({ name: "The Glass House", entityType: "weddings.venue" });
  });

  it("refuses a sighting under a more general type the tenant has not approved, also when it matches a stored record", async () => {
    const ctx = await makeTenant(handle);
    await pin(ctx, before, { entityType: "weddings.venue", industryVersion: 1 });
    const url = "https://www.orchardbarn.example/";
    const created = await writeOrganization(handle.db, ctx, { entityType: "weddings.venue", fields: from(url, { name: "Orchard Barn", domain: "orchardbarn.example", "attributes.guestCapacity": 120 }) }, before);
    if (created.outcome !== "created") throw new Error("setup");
    const refused = [{ path: "entityType", message: "This tenant has no approved entity type for weddings.business" }];
    const sighting = (values: Record<string, unknown>) =>
      writeOrganization(handle.db, ctx, { entityType: "weddings.business", fields: from("https://directory.example/orchard-barn", { name: "Orchard Barn", domain: "orchardbarn.example", ...values }) }, before);
    // With a value the venue has no field for, with one it has, and with none: refused each time, nothing stored.
    expect(await fieldErrors(sighting({ "attributes.territory": "North coast" }))).toEqual(refused);
    expect(await fieldErrors(sighting({ "attributes.priceTier": "luxury" }))).toEqual(refused);
    expect(await fieldErrors(sighting({}))).toEqual(refused);
    expect(await getOrganization(handle.db, ctx, created.organizationId)).toMatchObject({ entityType: "weddings.venue", attributes: { guestCapacity: 120 }, version: 1 });
    expect((await listProvenance(handle.db, ctx, "organization", created.organizationId)).filter((row) => row.sourceUrl?.startsWith("https://directory.example/"))).toHaveLength(0);
  });

  it("refuses to merge a queued candidate whose type the tenant has not approved", async () => {
    const ctx = await makeTenant(handle);
    await pin(ctx, before, { entityType: "weddings.business", industryVersion: 1 });
    const draft = await saveContract(handle.db, ctx, { kind: "entity_schema", data: { name: "Venues", entityType: "weddings.venue", industryVersion: 1 } }, before);
    const first = await writeOrganization(handle.db, ctx, { entityType: "weddings.business", fields: from("https://www.seacliff.example/", { name: "Sea Cliff", domain: "seacliff.example" }) }, before);
    if (first.outcome !== "created") throw new Error("setup");
    const precise = await writeOrganization(
      handle.db,
      ctx,
      { entityType: "weddings.venue", fields: from("https://directory.example/sea-cliff", { name: "Sea Cliff", domain: "seacliff.example", "attributes.guestCapacity": 90 }) },
      before,
    );
    if (precise.outcome !== "review") throw new Error("setup");
    const merge = () => resolveOrganizationReview(handle.db, asOperator(ctx), precise.reviewItemId, { action: "merge", organizationId: first.organizationId }, before);
    // Without an approved venue type the record could not move, so the item stays open.
    expect(await fieldErrors(merge())).toEqual([{ path: "entityType", message: "This tenant has no approved entity type for weddings.venue" }]);
    expect(await listOpenReviewItems(handle.db, ctx)).toHaveLength(1);
    await approveContract(handle.db, asOperator(ctx), draft.contractId, draft.version, { registry: before });
    await merge();
    expect(await getOrganization(handle.db, ctx, first.organizationId)).toMatchObject({ entityType: "weddings.venue", attributes: { guestCapacity: 90 } });
  });

  it("lets an operator move a record directly, and refuses the move while the record does not fit the new type", async () => {
    const ctx = await makeTenant(handle);
    await pin(ctx, before, { entityType: "weddings.business", industryVersion: 1 });
    await pin(ctx, before, { entityType: "weddings.venue", industryVersion: 1, requireFields: ["guestCapacity"] });
    const url = "https://www.orchardbarn.example/";
    const written = await writeOrganization(handle.db, ctx, { entityType: "weddings.business", fields: from(url, { name: "Orchard Barn", domain: "orchardbarn.example" }) }, before);
    if (written.outcome !== "created") throw new Error("setup");
    const operator = asOperator(ctx);
    // The venue type requires a capacity, which the business record does not have.
    expect(await fieldErrors(addOrganizationFields(handle.db, operator, written.organizationId, { entityType: "weddings.venue", fields: typedIn({ "attributes.priceTier": "mid" }) }, before))).toEqual([
      { path: "attributes.guestCapacity", message: "weddings.venue needs this field" },
    ]);
    expect((await getOrganization(handle.db, ctx, written.organizationId)).entityType).toBe("weddings.business");
    const moved = await addOrganizationFields(
      handle.db,
      operator,
      written.organizationId,
      { entityType: "weddings.venue", fields: typedIn({ "attributes.guestCapacity": 150 }) },
      before,
    );
    expect(moved).toMatchObject({ entityType: "weddings.venue", attributes: { guestCapacity: 150 } });
  });
});

describe("msf WI-23-T04: an industry change waits for an explicit upgrade", () => {
  it("keeps validating against the pinned version until the operator previews and approves the new one", async () => {
    const ctx = await makeTenant(handle);
    const layer = await pin(ctx, before, { entityType: "weddings.venue", industryVersion: 1 });
    const write = (name: string, attributes: Record<string, unknown>, registry: EntityTypeRegistry) =>
      writeOrganization(
        handle.db,
        ctx,
        { entityType: "weddings.venue", fields: from(`https://${name}.example/`, { name, domain: `${name}.example`, ...attributes }) },
        registry,
      );
    expect((await write("harbor", { "attributes.guestCapacity": 180 }, before)).outcome).toBe("created");

    // Version 2 of the type and of its parent are published. Nothing changes for this tenant.
    expect((await getEntityType(handle.db, ctx, "weddings.venue", after))!.lineage).toEqual(["weddings.business@1", "weddings.venue@1"]);
    expect((await write("cliff", { "attributes.guestCapacity": 90 }, after)).outcome).toBe("created");
    expect(await fieldErrors(write("ridge", { "attributes.bookingLeadMonths": 9 }, after))).toEqual([
      { path: "attributes.bookingLeadMonths", message: "weddings.venue has no field bookingLeadMonths" },
    ]);

    // A saved draft of the upgrade still changes nothing.
    const draft = await saveContract(
      handle.db,
      ctx,
      { kind: "entity_schema", contractId: layer.contractId, data: { name: "Our type", entityType: "weddings.venue", industryVersion: 2 } },
      after,
    );
    expect(draft.version).toBe(2);
    expect((await getEntityType(handle.db, ctx, "weddings.venue", after))!.version).toBe(1);

    const preview = await previewEntitySchema(handle.db, ctx, layer.contractId, 2, after);
    expect(preview).toMatchObject({
      entityType: "weddings.venue",
      from: { version: 1, industryVersion: 1 },
      to: { version: 2, industryVersion: 2 },
      addedFields: ["bookingLeadMonths", "ceremonySite"],
      removedFields: [],
      blockingAudiences: [],
    });
    expect(preview.failing.total).toBe(2);
    expect(preview.failing.records.map((record) => [record.name, record.errors])).toEqual([
      ["cliff", [{ path: "attributes.ceremonySite", message: "weddings.venue needs this field" }]],
      ["harbor", [{ path: "attributes.ceremonySite", message: "weddings.venue needs this field" }]],
    ]);

    // Approving without having seen the failing records is refused; so is a count that is out of date.
    const approve = (acknowledgedFailing?: number) =>
      approveContract(handle.db, asOperator(ctx), layer.contractId, 2, { acknowledgedFailing, registry: after });
    expect(await fieldErrors(approve())).toEqual([{ path: "acknowledgedFailing", message: expect.stringMatching(/^2 stored records would not fit/) }]);
    // The count must be the one the preview shows now; a larger number made up by the caller is no acknowledgement.
    expect(await fieldErrors(approve(2_000_000_000))).toEqual([{ path: "acknowledgedFailing", message: expect.stringMatching(/^2 stored records would not fit/) }]);
    expect(await fieldErrors(approve(1))).toHaveLength(1);
    expect((await getEntityType(handle.db, ctx, "weddings.venue", after))!.version).toBe(1);

    await approve(2);
    const active = (await getEntityType(handle.db, ctx, "weddings.venue", after))!;
    expect(active.lineage).toEqual(["weddings.business@2", "weddings.venue@2"]);
    const activated = await listEvents(handle.db, ctx, { type: "entity_schema.activated" });
    expect(activated).toHaveLength(2);
    expect(activated[0]!.payload).toMatchObject({ entityType: "weddings.venue", from: { industryVersion: 1 }, to: { industryVersion: 2 }, failingRecords: 2 });

    // New records need the new field; the ones stored before stay, and can be filled in one field at a time.
    expect(await fieldErrors(write("ridge", { "attributes.guestCapacity": 60 }, after))).toEqual([
      { path: "attributes.ceremonySite", message: "weddings.venue needs this field" },
    ]);
    expect((await write("harbor", { "attributes.bookingLeadMonths": 12 }, after)).outcome).toBe("merged");
    expect((await previewEntitySchema(handle.db, ctx, layer.contractId, 2, after)).failing.total).toBe(2);
  });
});

describe("msf WI-23-T05: an upgrade that drops a targeted role is blocked", () => {
  it("refuses the version that removes a role an audience targets, and applies one that keeps it", async () => {
    const ctx = await makeTenant(handle);
    const layer = await pin(ctx, before, { entityType: "automotive.retailer", industryVersion: 1 });
    const profile = await saveContract(handle.db, ctx, { kind: "business_profile", data: { name: "Buyer service", businessModel: "b2b", jurisdictions: ["US-CA"] } });
    const audience = (roles: string[], contractId?: string) =>
      saveContract(
        handle.db,
        ctx,
        {
          kind: "audience_spec",
          contractId,
          data: {
            name: "Dealer internet sales",
            kind: "organization",
            businessProfileId: profile.contractId,
            targetEntityType: "automotive.retailer",
            roles,
            geography: { regions: ["US"] },
            allowedChannels: ["email"],
            volume: { targetCount: 100 },
          },
        },
        after,
      );
    // An audience can only select roles its target type defines.
    expect(await fieldErrors(audience(["Internet Sales Manager", "Fleet Manager"]))).toEqual([
      { path: "roles.1", message: "automotive.retailer has no role named Fleet Manager" },
    ]);
    const spec = await audience(["Internet Sales Manager"]);

    // A title stored under version 1's taxonomy.
    const dealer = await writeOrganization(handle.db, ctx, { entityType: "automotive.retailer", fields: from("https://northside.example/", { name: "Northside Motors", domain: "northside.example" }) }, after);
    if (dealer.outcome !== "created") throw new Error("setup");
    const person = await createPerson(handle.db, ctx, { fields: from("https://northside.example/staff", { fullName: "Dana Reyes" }) });
    const employment = await recordRole(
      handle.db,
      ctx,
      { personId: person.id, organizationId: dealer.organizationId, title: "Digital Sales Lead", source: externalSource("https://northside.example/staff") },
      { registry: after },
    );
    expect(employment).toMatchObject({ rawTitle: "Digital Sales Lead", role: null, decisionRole: "unknown" });

    const upgrade = async (industryVersion: number) =>
      saveContract(
        handle.db,
        ctx,
        { kind: "entity_schema", contractId: layer.contractId, data: { name: "Our type", entityType: "automotive.retailer", industryVersion } },
        after,
      );
    const second = await upgrade(2);
    const preview = await previewEntitySchema(handle.db, ctx, layer.contractId, second.version, after);
    expect(preview.blockingAudiences).toEqual([
      { contractId: spec.contractId, version: 1, name: "Dealer internet sales", missingRoles: ["Internet Sales Manager"] },
    ]);
    expect(
      await fieldErrors(approveContract(handle.db, asOperator(ctx), layer.contractId, second.version, { acknowledgedFailing: 0, registry: after })),
    ).toEqual([{ path: "roles", message: expect.stringMatching(/^Dealer internet sales \(version 1\) targets Internet Sales Manager/) }]);
    expect((await getEntityType(handle.db, ctx, "automotive.retailer", after))!.version).toBe(1);
    expect(await listEvents(handle.db, ctx, { type: "entity_schema.activated" })).toHaveLength(1);

    const third = await upgrade(3);
    expect((await previewEntitySchema(handle.db, ctx, layer.contractId, third.version, after)).blockingAudiences).toEqual([]);
    await approveContract(handle.db, asOperator(ctx), layer.contractId, third.version, { registry: after });
    const active = (await getEntityType(handle.db, ctx, "automotive.retailer", after))!;
    expect(active.version).toBe(3);
    expect(active.roles.map((entry) => entry.name)).toEqual(["General Manager", "Internet Sales Manager", "Digital Sales Lead"]);
    // Stored titles are read again through the new taxonomy.
    const { getEmployment } = await import("./repositories/employments");
    expect(await getEmployment(handle.db, ctx, employment.id)).toMatchObject({ role: "Digital Sales Lead", decisionRole: "decision_maker" });
    // The audience is still valid, and still limited to the roles the active version has.
    expect((await audience(["Digital Sales Lead"], spec.contractId)).version).toBe(2);
  });
});
