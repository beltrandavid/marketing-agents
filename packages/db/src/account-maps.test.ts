import { EntityTypeRegistry } from "@marketing-agents/core";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { openDatabase, type DatabaseHandle } from "./client";
import { AccessRefusedError, OperatorRequiredError, ValidationError, VersionConflictError } from "./errors";
import { accountMap, recordOrganizationStatus, relateOrganizations } from "./repositories/account-map";
import { checkContact, recordConsent, recordSuppression } from "./repositories/consent";
import { approveContract, saveContract } from "./repositories/contracts";
import { getEmployment, recordRole, recordRoleEnded, recordRosterSnapshot, sweepRoleStatus } from "./repositories/employments";
import { createLead, createPerson, getContactPoint, getPerson, listOpenReviewItems, listProvenance, recordDeliverability, writeContactPoint, writeOrganization } from "./repositories/entities";
import { listEvents } from "./repositories/events";
import { insertProvenance } from "./repositories/provenance";
import { erasePerson, resolvePersonReview, writePerson, type PersonWriteResult } from "./repositories/people";
import { latestScores, recordScore } from "./repositories/scores";
import { setTenantLimits } from "./repositories/tenants";
import * as schema from "./schema";
import { asOperator, externalSource, makeTenant, openTestDatabase, snapshotHash } from "./testing";
import type { TenantContext } from "./tenant-context";

let handle: DatabaseHandle;

beforeAll(() => {
  handle = openTestDatabase();
});

afterAll(async () => {
  await handle?.close();
});

const role = (name: string, fn: string, seniority: string, decisionRole: string, titles: string[] = []) => ({ name, titles, function: fn, seniority, decisionRole });
const registry = new EntityTypeRegistry([
  {
    key: "automotive.retailer",
    version: 1,
    entity: "organization",
    label: "Vehicle retailer",
    roles: [
      role("Dealer Principal", "executive", "owner", "decision_maker"),
      role("General Manager", "executive", "executive", "decision_maker", ["GM"]),
      role("General Sales Manager", "sales", "director", "decision_maker"),
      role("Sales Representative", "sales", "staff", "user", ["Sales Consultant"]),
    ],
  },
]);

const day = (n: number) => new Date(Date.UTC(2026, 8, 1) + n * 24 * 60 * 60 * 1000);
const from = (url: string, values: Record<string, unknown>, at?: Date) =>
  Object.entries(values).map(([field, value]) => ({ field, value, provenance: externalSource(url, at) }));

/** A tenant whose dealers use the fixture taxonomy. */
async function dealerTenant(): Promise<TenantContext> {
  const ctx = await makeTenant(handle);
  const layer = await saveContract(handle.db, ctx, { kind: "entity_schema", data: { name: "Dealers", entityType: "automotive.retailer", industryVersion: 1 } }, registry);
  await approveContract(handle.db, asOperator(ctx), layer.contractId, 1, { registry });
  return ctx;
}

async function dealer(ctx: TenantContext, name: string): Promise<string> {
  const slug = name.toLowerCase().replace(/[^a-z]+/g, "");
  const result = await writeOrganization(
    handle.db,
    ctx,
    { entityType: "automotive.retailer", fields: from(`https://${slug}.example/`, { name, domain: `${slug}.example`, address: "1 Auto Row" }) },
    registry,
  );
  if (result.outcome !== "created") throw new Error("setup");
  return result.organizationId;
}

function stored(result: PersonWriteResult) {
  if (result.outcome !== "created" && result.outcome !== "merged") throw new Error(`Expected a stored person, got ${result.outcome}`);
  return result;
}

/** Write a person a staff page lists, with their email when the page shows one. */
async function staff(
  ctx: TenantContext,
  organizationId: string,
  page: string,
  fullName: string,
  title: string,
  email?: string,
  at: Date = day(0),
  now: Date = day(1),
  on: DatabaseHandle = handle,
) {
  return writePerson(
    on.db,
    ctx,
    {
      fields: from(page, { fullName }, at),
      contactPoints: email
        ? [{ channel: "email", value: email, obtainedVia: "published_on_business_site", permittedUses: ["marketing"], provenance: externalSource(page, at) }]
        : [],
      role: { organizationId, title, source: externalSource(page, at) },
    },
    { now, registry },
  );
}

describe("msf WI-21-T01: account map lists decision makers across a dealer group", () => {
  it("groups people per rooftop and at group level, keeps an unmapped title as written, and stays inside the tenant", async () => {
    const ctx = await dealerTenant();
    const group = await dealer(ctx, "Summit Auto Group");
    const north = await dealer(ctx, "Summit Toyota North");
    const south = await dealer(ctx, "Summit Honda South");
    const source = externalSource("https://summitautogroup.example/locations");
    expect(await relateOrganizations(handle.db, ctx, { from: group, to: north, kind: "parent_of", source })).toMatchObject({ created: true });
    await relateOrganizations(handle.db, ctx, { from: group, to: south, kind: "parent_of", source });
    // The same link from a second source adds the source, not a second link.
    expect(
      await relateOrganizations(handle.db, ctx, { from: group, to: south, kind: "parent_of", source: externalSource("https://registry.example/summit") }),
    ).toMatchObject({ created: false });

    await staff(ctx, group, "https://summitautogroup.example/leadership", "Morgan Ellis", "Dealer Principal", "morgan@summitautogroup.example");
    await staff(ctx, north, "https://summittoyotanorth.example/staff", "Priya Shah", "GM", "priya@summittoyotanorth.example");
    await staff(ctx, north, "https://summittoyotanorth.example/staff", "Luis Romero", "Sales Consultant");
    await staff(ctx, north, "https://summittoyotanorth.example/staff", "Ines Park", "Customer Delight Ninja");
    await staff(ctx, south, "https://summithondasouth.example/team", "Theo Grant", "General Sales Manager");
    await staff(ctx, south, "https://summithondasouth.example/team", "Avery Cole", "General Manager");

    // Another tenant with a group of the same name.
    const other = await dealerTenant();
    const otherGroup = await dealer(other, "Summit Auto Group");
    await staff(other, otherGroup, "https://summitautogroup.example/leadership", "Someone Else", "Dealer Principal");

    const map = await accountMap(handle.db, ctx, group);
    expect(map.map((organization) => [organization.name, organization.depth, organization.parentId])).toEqual([
      ["Summit Auto Group", 0, null],
      ["Summit Honda South", 1, group],
      ["Summit Toyota North", 1, group],
    ]);
    const people = (name: string) => map.find((organization) => organization.name === name)!.people;
    expect(people("Summit Auto Group").map((person) => person.fullName)).toEqual(["Morgan Ellis"]);
    expect(people("Summit Toyota North").map((person) => [person.fullName, person.roles[0]!.title, person.roles[0]!.role, person.roles[0]!.function])).toEqual([
      ["Ines Park", "Customer Delight Ninja", null, "unknown"],
      ["Luis Romero", "Sales Consultant", "Sales Representative", "sales"],
      ["Priya Shah", "GM", "General Manager", "executive"],
    ]);
    expect(people("Summit Toyota North")[2]!.contactPoints).toEqual([
      expect.objectContaining({ channel: "email", value: "priya@summittoyotanorth.example", deliverability: "unverified", reachable: true, suppressed: false }),
    ]);
    expect(map[0]).toMatchObject({ entityType: "automotive.retailer", address: "1 Auto Row", status: "unknown" });

    const deciders = await accountMap(handle.db, ctx, group, { decisionRole: "decision_maker" });
    expect(deciders.map((organization) => [organization.name, organization.people.map((person) => person.fullName)])).toEqual([
      ["Summit Auto Group", ["Morgan Ellis"]],
      ["Summit Honda South", ["Avery Cole", "Theo Grant"]],
      ["Summit Toyota North", ["Priya Shah"]],
    ]);
    // A rooftop asked for on its own is just that rooftop.
    expect((await accountMap(handle.db, ctx, north)).map((organization) => organization.name)).toEqual(["Summit Toyota North"]);

    await expect(accountMap(handle.db, other, group)).rejects.toBeInstanceOf(AccessRefusedError);
    const theirs = await accountMap(handle.db, other, otherGroup);
    expect(theirs).toHaveLength(1);
    expect(theirs[0]!.people.map((person) => person.fullName)).toEqual(["Someone Else"]);
    await expect(relateOrganizations(handle.db, ctx, { from: group, to: otherGroup, kind: "parent_of", source })).rejects.toBeInstanceOf(AccessRefusedError);
    await expect(relateOrganizations(handle.db, ctx, { from: group, to: group, kind: "parent_of", source })).rejects.toBeInstanceOf(ValidationError);
  });

  it("follows a loop of parent links once, and records an organization's own status from the newest source", async () => {
    const ctx = await dealerTenant();
    const a = await dealer(ctx, "Loop One");
    const b = await dealer(ctx, "Loop Two");
    const source = externalSource("https://loopone.example/about");
    await relateOrganizations(handle.db, ctx, { from: a, to: b, kind: "parent_of", source });
    await relateOrganizations(handle.db, ctx, { from: b, to: a, kind: "parent_of", source });
    expect((await accountMap(handle.db, ctx, a)).map((organization) => organization.name)).toEqual(["Loop One", "Loop Two"]);
    // A link that takes effect later is not part of today's map; one already in effect is.
    const later = await dealer(ctx, "Loop Later");
    const already = await dealer(ctx, "Loop Already");
    await relateOrganizations(handle.db, ctx, { from: a, to: later, kind: "parent_of", source, validFrom: new Date(Date.now() + 86_400_000) });
    await relateOrganizations(handle.db, ctx, { from: a, to: already, kind: "parent_of", source, validFrom: day(0) });
    expect((await accountMap(handle.db, ctx, a)).map((organization) => organization.name).sort()).toEqual(["Loop Already", "Loop One", "Loop Two"]);

    const closed = await recordOrganizationStatus(handle.db, ctx, a, { status: "closed", source: externalSource("https://registry.example/loop", day(10)) });
    expect(closed.status).toBe("closed");
    // An older source arriving late adds its provenance and changes nothing.
    const late = await recordOrganizationStatus(handle.db, ctx, a, { status: "open", source: externalSource("https://directory.example/loop", day(2)) });
    expect(late.status).toBe("closed");
    expect(await listEvents(handle.db, ctx, { type: "organization.status_changed", subjectId: a })).toHaveLength(1);
    expect((await listProvenance(handle.db, ctx, "organization", a)).filter((row) => row.field === "status")).toHaveLength(2);
  });
});

describe("msf WI-21-T04: one person at two organizations keeps both roles, and a name variant goes to review", () => {
  it("merges the same name and email seen at two rooftops, and queues a name variant with no shared contact point", async () => {
    const ctx = await dealerTenant();
    const north = await dealer(ctx, "Ridge Toyota");
    const south = await dealer(ctx, "Ridge Honda");
    const first = stored(await staff(ctx, north, "https://ridgetoyota.example/staff", "Jonathan Ortiz", "General Manager", "jortiz@ridgeauto.example"));
    const second = stored(await staff(ctx, south, "https://ridgehonda.example/team", "Jonathan Ortiz", "GM", "JOrtiz@RidgeAuto.example"));
    expect(first.outcome).toBe("created");
    expect(second).toMatchObject({ outcome: "merged", personId: first.personId });
    expect(second.employmentId).not.toBe(first.employmentId);

    const roles = await handle.db.select().from(schema.employments).where(sql`${schema.employments.personId} = ${first.personId}`);
    expect(roles.map((row) => [row.organizationId, row.role, row.status]).sort()).toEqual(
      [
        [north, "General Manager", "active"],
        [south, "General Manager", "active"],
      ].sort(),
    );
    const sources = (await listProvenance(handle.db, ctx, "person", first.personId)).map((row) => row.sourceUrl);
    expect(new Set(sources)).toEqual(new Set(["https://ridgetoyota.example/staff", "https://ridgehonda.example/team"]));
    for (const id of [first.employmentId!, second.employmentId!]) {
      const changes = await listEvents(handle.db, ctx, { type: "employment.status_changed", subjectId: id });
      expect(changes.map((event) => event.payload)).toEqual([{ from: null, to: "active", reason: "listed" }]);
    }

    // The same page again changes nothing; the same person under another title at the same rooftop is a second role.
    const again = stored(await staff(ctx, north, "https://ridgetoyota.example/staff", "Jonathan Ortiz", "General Manager", "jortiz@ridgeauto.example"));
    expect(again.employmentId).toBe(first.employmentId);
    expect((await getEmployment(handle.db, ctx, first.employmentId!)).version).toBe(roles.find((row) => row.id === first.employmentId)!.version);

    // "Jon Ortiz" with no address in common could be him or someone else: a person decides.
    const variant = await staff(ctx, south, "https://ridgehonda.example/service", "Jon Ortiz", "Service Advisor");
    expect(variant).toMatchObject({ outcome: "review", matchedIds: [first.personId] });
    const [item] = (await listOpenReviewItems(handle.db, ctx)).filter((row) => row.entityType === "person");
    expect(item).toMatchObject({ reason: "name_variant", status: "open", matchedIds: [first.personId] });
    expect(await handle.db.select().from(schema.people).where(sql`${schema.people.tenantId} = ${ctx.tenantId}`)).toHaveLength(1);

    // The same name with a different email at the same rooftop is not assumed to be the same person either.
    expect(await staff(ctx, north, "https://ridgetoyota.example/staff", "Jonathan Ortiz", "General Manager", "jon.ortiz@elsewhere.example")).toMatchObject({
      outcome: "review",
    });

    await expect(resolvePersonReview(handle.db, ctx, item!.id, { action: "reject" })).rejects.toBeInstanceOf(OperatorRequiredError);
    const merged = await resolvePersonReview(handle.db, asOperator(ctx), item!.id, { action: "merge", personId: first.personId }, { now: day(1), registry });
    expect(merged).toMatchObject({ status: "merged", resolvedEntityId: first.personId });
    const after = await handle.db.select().from(schema.employments).where(sql`${schema.employments.personId} = ${first.personId}`);
    expect(after.map((row) => row.rawTitle).sort()).toEqual(["GM", "General Manager", "Service Advisor"]);
    expect((await getPerson(handle.db, ctx, first.personId)).fullName).toBe("Jonathan Ortiz");
  });

  it("keeps recognizing two people who share a name, asks about a candidate once, and applies the answer", async () => {
    const ctx = await dealerTenant();
    const north = await dealer(ctx, "Valley Ford");
    const south = await dealer(ctx, "Valley Nissan");
    const northPage = "https://valleyford.example/staff";
    const southPage = "https://valleynissan.example/staff";
    const people = () => handle.db.select().from(schema.people).where(sql`${schema.people.tenantId} = ${ctx.tenantId}`);
    const open = async () => (await listOpenReviewItems(handle.db, ctx)).filter((row) => row.entityType === "person");

    const first = stored(await staff(ctx, north, northPage, "John Smith", "Sales Manager"));
    // A John Smith at another dealer may be him or not. Three crawls of that page ask once.
    const asked = await staff(ctx, south, southPage, "John Smith", "Service Manager");
    expect(asked).toMatchObject({ outcome: "review", matchedIds: [first.personId] });
    for (const at of [day(2), day(3)]) {
      expect(await staff(ctx, south, southPage, "John Smith", "Service Manager", undefined, at, day(4))).toEqual(asked);
    }
    expect(await open()).toHaveLength(1);
    // An operator says he is someone else. From then on each page's John Smith is the one who works there.
    if (asked.outcome !== "review") throw new Error("setup");
    const second = await resolvePersonReview(handle.db, asOperator(ctx), asked.reviewItemId, { action: "create" }, { now: day(4), registry });
    expect(await people()).toHaveLength(2);
    for (const at of [day(5), day(6)]) {
      expect(await staff(ctx, north, northPage, "John Smith", "Sales Manager", undefined, at, day(7))).toEqual({
        outcome: "merged",
        personId: first.personId,
        employmentId: first.employmentId,
      });
      expect(await staff(ctx, south, southPage, "Mr. John Smith, MBA", "Service Manager", undefined, at, day(7))).toMatchObject({
        outcome: "merged",
        personId: second.resolvedEntityId,
      });
    }
    expect(await open()).toHaveLength(0);
    expect(await people()).toHaveLength(2);
    // The page still lists him and the write said so, so the roster check does not mark him departed.
    const snapshot = await recordRosterSnapshot(
      handle.db,
      ctx,
      { organizationId: north, source: externalSource(northPage, day(6)), listed: [first.employmentId!] },
      { now: day(7) },
    );
    expect(snapshot).toEqual({ departed: [] });
    expect((await getEmployment(handle.db, ctx, first.employmentId!)).status).toBe("active");

    // A shortened name is asked about once too, and a rejection is remembered instead of queued again.
    const short = await staff(ctx, north, northPage, "J. Smith", "Finance Manager", undefined, day(6), day(7));
    expect(short).toMatchObject({ outcome: "review" });
    expect(await staff(ctx, north, northPage, "J. Smith", "Finance Manager", undefined, day(8), day(9))).toEqual(short);
    if (short.outcome !== "review") throw new Error("setup");
    // While it waits, the people it may be are not marked departed by a page that lists only the short name.
    const other = stored(await staff(ctx, north, northPage, "Dana Reyes", "Controller", undefined, day(8), day(9)));
    const waiting = await recordRosterSnapshot(
      handle.db,
      ctx,
      { organizationId: north, source: externalSource(northPage, day(8)), listed: [other.employmentId!], unresolved: short.matchedIds },
      { now: day(9) },
    );
    expect(waiting).toEqual({ departed: [] });
    await resolvePersonReview(handle.db, asOperator(ctx), short.reviewItemId, { action: "reject" }, { now: day(9), registry });
    expect(await staff(ctx, north, northPage, "J. Smith", "Finance Manager", undefined, day(10), day(11))).toEqual({ outcome: "rejected", reviewItemId: short.reviewItemId });
    expect(await open()).toHaveLength(0);
    expect(await people()).toHaveLength(3);

    // A bare name, with no role and no address of its own, is asked about once while the question is open, but
    // the answer about one is not applied to the next person of that name.
    const bare = (at: Date) => writePerson(handle.db, ctx, { fields: from("https://directory.example/smith", { fullName: "John Smith" }, at) }, { now: day(12), registry });
    const unknown = await bare(day(10));
    expect(unknown).toMatchObject({ outcome: "review" });
    expect(await bare(day(11))).toEqual(unknown);
    if (unknown.outcome !== "review") throw new Error("setup");
    await resolvePersonReview(handle.db, asOperator(ctx), unknown.reviewItemId, { action: "merge", personId: first.personId }, { now: day(12), registry });
    const next = await bare(day(11));
    expect(next).toMatchObject({ outcome: "review" });
    expect(next).not.toMatchObject({ reviewItemId: unknown.reviewItemId });
    expect(await people()).toHaveLength(3);
  });

  it("does not merge two entries of one name on one page, or two people who share a team mailbox", async () => {
    const ctx = await dealerTenant();
    const rooftop = await dealer(ctx, "Lakeside Chevrolet");
    const page = "https://lakesidechevrolet.example/staff";
    const people = () => handle.db.select().from(schema.people).where(sql`${schema.people.tenantId} = ${ctx.tenantId}`);
    const listedWith = (fullName: string, title: string, point: { channel: "phone" | "email"; value: string }) =>
      writePerson(
        handle.db,
        ctx,
        {
          fields: from(page, { fullName }, day(0)),
          contactPoints: [{ ...point, region: "US", obtainedVia: "published_on_business_site", permittedUses: ["marketing"], provenance: externalSource(page, day(0)) }],
          role: { organizationId: rooftop, title, source: externalSource(page, day(0)) },
        },
        { now: day(1), registry },
      );

    // One snapshot lists Jose Garcia twice, with different titles and phones: possibly two people.
    const sales = stored(await listedWith("Jose Garcia", "Sales Consultant", { channel: "phone", value: "(714) 555-0101" }));
    const finance = await listedWith("Jose Garcia", "Finance Manager", { channel: "phone", value: "(714) 555-0102" });
    expect(finance).toMatchObject({ outcome: "review", matchedIds: [sales.personId] });
    const [item] = (await listOpenReviewItems(handle.db, ctx)).filter((row) => row.entityType === "person");
    expect(item).toMatchObject({ reason: "same_name_same_page" });
    // Processing the first entry again is still the same person and the same role.
    expect(await listedWith("Jose Garcia", "Sales Consultant", { channel: "phone", value: "(714) 555-0101" })).toEqual({
      outcome: "merged",
      personId: sales.personId,
      employmentId: sales.employmentId,
    });
    if (finance.outcome !== "review") throw new Error("setup");
    // The page changes and now lists the Finance Manager first. The question is still open, so the entry waits
    // on it instead of merging into the one Jose Garcia stored so far.
    const changed = { ...externalSource(page, day(3)), snapshotHash: snapshotHash("lakeside staff, changed") };
    const reordered = await writePerson(
      handle.db,
      ctx,
      { fields: [{ field: "fullName", value: "Jose Garcia", provenance: changed }], role: { organizationId: rooftop, title: "Finance Manager", source: changed } },
      { now: day(4), registry },
    );
    expect(reordered).toEqual({ outcome: "review", reviewItemId: finance.reviewItemId, matchedIds: [sales.personId] });
    expect((await accountMap(handle.db, ctx, rooftop))[0]!.people.map((person) => person.roles.map((held) => held.title))).toEqual([["Sales Consultant"]]);
    expect((await listOpenReviewItems(handle.db, ctx)).filter((row) => row.entityType === "person")).toHaveLength(1);
    // Told they are two people, later crawls tell them apart by title.
    const second = await resolvePersonReview(handle.db, asOperator(ctx), finance.reviewItemId, { action: "create" }, { now: day(1), registry });
    expect(second.resolvedEntityId).not.toBe(sales.personId);
    expect(await staff(ctx, rooftop, page, "Jose Garcia", "Finance Manager", undefined, day(5), day(6))).toMatchObject({ outcome: "merged", personId: second.resolvedEntityId });
    expect(await staff(ctx, rooftop, page, "Jose Garcia", "Sales Consultant", undefined, day(5), day(6))).toMatchObject({ outcome: "merged", personId: sales.personId });

    // A title is not a first name, and the office mailbox is not either doctor's own address.
    const ana = stored(await listedWith("Dr. Ana Ruiz", "Owner", { channel: "email", value: "office@lakesidechevrolet.example" }));
    const alan = await listedWith("Dr. Alan Ruiz", "Service Director", { channel: "email", value: "office@lakesidechevrolet.example" });
    expect(alan).toMatchObject({ outcome: "created" });
    expect(stored(alan).personId).not.toBe(ana.personId);
    // The same doctor without the title is the same person.
    expect(await staff(ctx, rooftop, page, "Ana Ruiz", "Owner", undefined, day(5), day(6))).toMatchObject({ outcome: "merged", personId: ana.personId });
    expect(await people()).toHaveLength(4);
  });

  it("keeps a father and son apart, and two entries of one name that list the same main line", async () => {
    const ctx = await dealerTenant();
    const rooftop = await dealer(ctx, "Koons Ford");
    const page = "https://koonsford.example/staff";
    const first = externalSource(page, day(0));
    const listed = (fullName: string, title: string, source = first, now = day(1), email?: string) =>
      writePerson(
        handle.db,
        ctx,
        {
          fields: [{ field: "fullName", value: fullName, provenance: source }],
          contactPoints: [
            { channel: "phone", value: "(703) 555-0100", region: "US", obtainedVia: "published_on_business_site", permittedUses: ["marketing"], provenance: source },
            ...(email ? [{ channel: "email" as const, value: email, obtainedVia: "published_on_business_site" as const, permittedUses: ["marketing" as const], provenance: source }] : []),
          ],
          role: { organizationId: rooftop, title, source },
        },
        { now, registry },
      );
    const reasons = async () => (await listOpenReviewItems(handle.db, ctx)).filter((row) => row.entityType === "person").map((row) => row.reason);
    const titles = async () =>
      Object.fromEntries((await accountMap(handle.db, ctx, rooftop))[0]!.people.map((person) => [person.fullName, person.roles.map((held) => held.title)]));

    // One snapshot lists the father and the son, both with the dealership's main line.
    const father = stored(await listed("Jim Koons", "Dealer Principal"));
    const son = await listed("Jim Koons Jr.", "General Manager");
    expect(son).toMatchObject({ outcome: "review", matchedIds: [father.personId] });
    expect(await reasons()).toEqual(["name_variant"]);
    if (son.outcome !== "review") throw new Error("setup");
    // The page changes and lists the son first: still the same question, and nothing is merged.
    const changed = { ...externalSource(page, day(3)), snapshotHash: snapshotHash("koons staff, changed") };
    expect(await listed("Jim Koons Jr.", "General Manager", changed, day(4))).toEqual({ outcome: "review", reviewItemId: son.reviewItemId, matchedIds: [father.personId] });
    expect(await titles()).toEqual({ "Jim Koons": ["Dealer Principal"] });
    // Told they are two people, each is recognized under his own name afterwards.
    const junior = await resolvePersonReview(handle.db, asOperator(ctx), son.reviewItemId, { action: "create" }, { now: day(4), registry });
    expect(junior.resolvedEntityId).not.toBe(father.personId);
    expect(await listed("Jim Koons, Jr.", "General Manager", changed, day(4))).toMatchObject({ outcome: "merged", personId: junior.resolvedEntityId });
    expect(await listed("Jim Koons", "Dealer Principal", changed, day(4))).toMatchObject({ outcome: "merged", personId: father.personId });
    expect(await titles()).toEqual({ "Jim Koons": ["Dealer Principal"], "Jim Koons Jr.": ["General Manager"] });
    // The son's own email under the name without the suffix is a question too, not a merge into either.
    const own = stored(await listed("Jim Koons Jr.", "General Manager", changed, day(4), "jim.jr@koonsford.example"));
    expect(own.personId).toBe(junior.resolvedEntityId);
    expect(await staff(ctx, rooftop, page, "Jim Koons", "Fleet Manager", "jim.jr@koonsford.example", day(3), day(4))).toMatchObject({
      outcome: "review",
      matchedIds: [junior.resolvedEntityId],
    });
    expect(await reasons()).toEqual(["contact_point_conflict"]);

    // One snapshot lists Jose Garcia twice, and both entries carry the main line: possibly two people.
    const sales = stored(await listed("Jose Garcia", "Sales Consultant"));
    const finance = await listed("Jose Garcia", "Finance Manager");
    expect(finance).toMatchObject({ outcome: "review", matchedIds: [sales.personId] });
    expect(await reasons()).toEqual(["contact_point_conflict", "same_name_same_page"]);
    // The first entry again is still the same person, and a later snapshot that lists him under a new title is too.
    expect(await listed("Jose Garcia", "Sales Consultant")).toEqual({ outcome: "merged", personId: sales.personId, employmentId: sales.employmentId });
    expect(await listed("Jose Garcia", "Sales Manager", changed, day(4))).toMatchObject({ outcome: "merged", personId: sales.personId });
  });

  it("asks when one snapshot lists two titles a person has held, and about a one-word name that gains a suffix", async () => {
    const ctx = await dealerTenant();
    const rooftop = await dealer(ctx, "Harbor Honda");
    const page = "https://harborhonda.example/staff";
    const snapshot = (n: number) => ({ ...externalSource(page, day(n)), snapshotHash: snapshotHash(`harbor staff ${n}`) });
    const listed = (fullName: string, title: string, n: number) =>
      writePerson(
        handle.db,
        ctx,
        { fields: [{ field: "fullName", value: fullName, provenance: snapshot(n) }], role: { organizationId: rooftop, title, source: snapshot(n) } },
        { now: day(n + 1), registry },
      );
    const open = async () => (await listOpenReviewItems(handle.db, ctx)).filter((row) => row.entityType === "person");

    // One page lists Jose Garcia as Sales Consultant, and a later snapshot as Finance Manager only: he changed jobs.
    const jose = stored(await listed("Jose Garcia", "Sales Consultant", 0));
    expect(await listed("Jose Garcia", "Finance Manager", 2)).toMatchObject({ outcome: "merged", personId: jose.personId });
    // A third snapshot lists both titles. He holds both already, but this page now has two entries of the name.
    expect(await listed("Jose Garcia", "Sales Consultant", 4)).toMatchObject({ outcome: "merged", personId: jose.personId });
    const second = await listed("Jose Garcia", "Finance Manager", 4);
    expect(second).toMatchObject({ outcome: "review", matchedIds: [jose.personId] });
    expect((await open()).map((row) => row.reason)).toEqual(["same_name_same_page"]);
    if (second.outcome !== "review") throw new Error("setup");
    // Writing the same entry again waits on the same question; an entry already stored from this snapshot merges.
    expect(await listed("Jose Garcia", "Finance Manager", 4)).toEqual(second);
    expect(await listed("Jose Garcia", "Sales Consultant", 4)).toMatchObject({ outcome: "merged", personId: jose.personId });
    // Told it is one person, later snapshots that list both do not ask again.
    await resolvePersonReview(handle.db, asOperator(ctx), second.reviewItemId, { action: "merge", personId: jose.personId }, { now: day(5), registry });
    for (const title of ["Sales Consultant", "Finance Manager"]) {
      expect(await listed("Jose Garcia", title, 6)).toMatchObject({ outcome: "merged", personId: jose.personId });
    }
    expect(await open()).toHaveLength(0);

    // A one-word name and the same name with a generational suffix may be two people as well.
    const prince = stored(await writePerson(handle.db, ctx, { fields: from(page, { fullName: "Prince" }) }, { now: day(1), registry }));
    expect(await writePerson(handle.db, ctx, { fields: from(page, { fullName: "Prince Jr." }) }, { now: day(1), registry })).toMatchObject({
      outcome: "review",
      matchedIds: [prince.personId],
    });
  });

  it("adds people stored later to an open question, and does not settle one on a title its holder left", async () => {
    const ctx = await dealerTenant();
    const rooftop = await dealer(ctx, "Ridge Toyota");
    const page = "https://ridgetoyota.example/staff";
    const jonathan = stored(await staff(ctx, rooftop, page, "Jonathan Ortiz", "General Manager"));
    const short = await staff(ctx, rooftop, page, "J. Ortiz", "Sales Consultant");
    expect(short).toMatchObject({ outcome: "review", matchedIds: [jonathan.personId] });
    // Jane Ortiz is stored afterwards. The next sighting of "J. Ortiz" may be her too, and the item says so.
    const jane = stored(await staff(ctx, rooftop, page, "Jane Ortiz", "General Sales Manager", undefined, day(1), day(3)));
    const again = await staff(ctx, rooftop, page, "J. Ortiz", "Sales Consultant", undefined, day(2), day(3));
    if (short.outcome !== "review" || again.outcome !== "review") throw new Error("setup");
    expect(again.reviewItemId).toBe(short.reviewItemId);
    expect([...again.matchedIds].sort()).toEqual([jonathan.personId, jane.personId].sort());
    const waiting = await recordRosterSnapshot(
      handle.db,
      ctx,
      { organizationId: rooftop, source: externalSource(page, day(2)), listed: [jonathan.employmentId!], unresolved: again.matchedIds },
      { now: day(3) },
    );
    expect(waiting).toEqual({ departed: [] });
    // So the operator can say it is her.
    const resolved = await resolvePersonReview(handle.db, asOperator(ctx), short.reviewItemId, { action: "merge", personId: jane.personId }, { now: day(3), registry });
    expect(resolved).toMatchObject({ status: "merged", resolvedEntityId: jane.personId });

    // Two people named Sam Cole work here, told apart by title, and the Sales Consultant leaves.
    const sales = stored(await staff(ctx, rooftop, page, "Sam Cole", "Sales Consultant", undefined, day(2), day(3)));
    const queued = await staff(ctx, rooftop, page, "Sam Cole", "General Manager", undefined, day(2), day(3));
    if (queued.outcome !== "review") throw new Error("setup");
    const manager = await resolvePersonReview(handle.db, asOperator(ctx), queued.reviewItemId, { action: "create" }, { now: day(3), registry });
    await recordRoleEnded(handle.db, ctx, sales.employmentId!, { source: externalSource("https://registry.example/licensees/9", day(10)) }, { now: day(11) });
    // A later page lists a Sam Cole as Sales Consultant: the one who left, back again, or the manager in a new
    // role. The old title alone does not decide it.
    const later = { ...externalSource(page, day(20)), snapshotHash: snapshotHash("ridge staff, later") };
    const listed = await writePerson(
      handle.db,
      ctx,
      { fields: [{ field: "fullName", value: "Sam Cole", provenance: later }], role: { organizationId: rooftop, title: "Sales Consultant", source: later } },
      { now: day(21), registry },
    );
    expect(listed).toMatchObject({ outcome: "review" });
    if (listed.outcome !== "review") throw new Error("setup");
    expect([...listed.matchedIds].sort()).toEqual([sales.personId, manager.resolvedEntityId!].sort());
    expect((await getEmployment(handle.db, ctx, sales.employmentId!)).status).toBe("departed");
  });

  it("marks a role departed when the page that listed it stops, and reopens it when a source lists it again", async () => {
    const ctx = await dealerTenant();
    const rooftop = await dealer(ctx, "Coast Mazda");
    const page = "https://coastmazda.example/staff";
    const kept = stored(await staff(ctx, rooftop, page, "Rosa Lind", "General Manager"));
    const left = stored(await staff(ctx, rooftop, page, "Sam Avery", "Sales Consultant", "sam@coastmazda.example"));

    await expect(
      recordRosterSnapshot(handle.db, ctx, { organizationId: rooftop, source: externalSource(page, day(30)), listed: [] }, { now: day(31) }),
    ).rejects.toBeInstanceOf(ValidationError);
    const snapshot = await recordRosterSnapshot(
      handle.db,
      ctx,
      { organizationId: rooftop, source: externalSource(page, day(30)), listed: [kept.employmentId!] },
      { now: day(31) },
    );
    expect(snapshot).toEqual({ departed: [left.employmentId] });
    expect(await getEmployment(handle.db, ctx, left.employmentId!)).toMatchObject({ status: "departed", endedAt: day(30), lastVerifiedAt: day(0) });
    expect(await getEmployment(handle.db, ctx, kept.employmentId!)).toMatchObject({ status: "active" });
    expect((await listEvents(handle.db, ctx, { type: "employment.status_changed", subjectId: left.employmentId! }))[0]!.payload).toEqual({
      from: "active",
      to: "departed",
      reason: "absent",
    });
    // Departed roles are left out of the map unless asked for.
    const names = async (includeDeparted: boolean) =>
      (await accountMap(handle.db, ctx, rooftop, { includeDeparted }))[0]!.people.map((person) => person.fullName);
    expect(await names(false)).toEqual(["Rosa Lind"]);
    expect(await names(true)).toEqual(["Rosa Lind", "Sam Avery"]);

    // A registry listing him later reopens the role; a stated ending closes it again.
    const reopened = await recordRole(
      handle.db,
      ctx,
      { personId: left.personId, organizationId: rooftop, title: "Sales Consultant", source: externalSource("https://registry.example/licensees/7", day(40)) },
      { now: day(41), registry },
    );
    expect(reopened).toMatchObject({ id: left.employmentId, status: "active", endedAt: null, lastVerifiedAt: day(40) });
    const ended = await recordRoleEnded(handle.db, ctx, left.employmentId!, { source: externalSource("https://registry.example/licensees/7", day(50)) }, { now: day(51) });
    expect(ended).toMatchObject({ status: "departed", endedAt: day(50) });

    // A bounce makes his address unreachable; consent is a separate question.
    const [point] = await handle.db.select().from(schema.contactPoints).where(sql`${schema.contactPoints.personId} = ${left.personId}`);
    await recordDeliverability(handle.db, ctx, point!.id, { status: "valid", checkedAt: day(5), verifier: "test-verifier" });
    await recordSuppression(handle.db, ctx, point!.id, { reason: "bounce", evidence: { code: "550" }, effectiveAt: day(20) });
    await recordDeliverability(handle.db, ctx, point!.id, { status: "valid", checkedAt: day(25), verifier: "test-verifier" });
    expect(await getContactPoint(handle.db, ctx, point!.id)).toMatchObject({ deliverability: "bounced", deliverabilityVerifier: "bounce" });
    expect((await listEvents(handle.db, ctx, { type: "contact_point.verified", subjectId: point!.id })).map((event) => event.payload)).toEqual([
      { from: "valid", to: "bounced", verifier: "bounce" },
      { from: "unverified", to: "valid", verifier: "test-verifier" },
    ]);
    const map = await accountMap(handle.db, ctx, rooftop, { includeDeparted: true });
    expect(map[0]!.people.find((person) => person.fullName === "Sam Avery")!.contactPoints[0]).toMatchObject({ deliverability: "bounced", reachable: false, suppressed: true });
  });
});

describe("msf WI-21-T05: the expiry sweep stores unknown and writes events", () => {
  it("moves a role past its window to unknown once, and changes nothing on a second run", async () => {
    const ctx = await dealerTenant();
    const rooftop = await dealer(ctx, "Valley Ford");
    // Last verified on day 0; on day 89 it is still inside the 90-day window.
    const person = stored(await staff(ctx, rooftop, "https://valleyford.example/staff", "Nora Kim", "General Manager", undefined, day(0), day(89)));
    const fresh = stored(await staff(ctx, rooftop, "https://valleyford.example/staff", "Eli Stone", "Sales Consultant", undefined, day(80), day(89)));
    expect(await sweepRoleStatus(handle.db, ctx, day(89))).toBe(0);
    expect((await getEmployment(handle.db, ctx, person.employmentId!)).status).toBe("active");

    // Two days later, with no new observation.
    expect(await sweepRoleStatus(handle.db, ctx, day(91))).toBe(1);
    expect((await getEmployment(handle.db, ctx, person.employmentId!)).status).toBe("unknown");
    expect((await getEmployment(handle.db, ctx, fresh.employmentId!)).status).toBe("active");
    expect(await sweepRoleStatus(handle.db, ctx, day(91))).toBe(0);
    const changes = await listEvents(handle.db, ctx, { type: "employment.status_changed", subjectId: person.employmentId! });
    expect(changes.map((event) => event.payload)).toEqual([
      { from: "active", to: "unknown", reason: "window" },
      { from: null, to: "active", reason: "listed" },
    ]);

    // The window is the tenant's own: widening it brings the role back, and only an operator may change it.
    await expect(setTenantLimits(handle.db, ctx, { monthlyCostCapUsd: 100, freshnessDays: 120 })).rejects.toBeInstanceOf(OperatorRequiredError);
    await setTenantLimits(handle.db, asOperator(ctx), { monthlyCostCapUsd: 100, freshnessDays: 120 });
    expect(await sweepRoleStatus(handle.db, ctx, day(91))).toBe(1);
    expect((await getEmployment(handle.db, ctx, person.employmentId!)).status).toBe("active");
    // A new listing after a lapse makes an unknown role active again at once.
    await setTenantLimits(handle.db, asOperator(ctx), { monthlyCostCapUsd: 100, freshnessDays: 30 });
    expect(await sweepRoleStatus(handle.db, ctx, day(125))).toBe(2);
    const relisted = stored(await staff(ctx, rooftop, "https://valleyford.example/staff", "Nora Kim", "General Manager", undefined, day(124), day(125)));
    expect(relisted.employmentId).toBe(person.employmentId);
    expect(await getEmployment(handle.db, ctx, person.employmentId!)).toMatchObject({ status: "active", lastVerifiedAt: day(124), firstSeenAt: day(0) });
  });
});

describe("msf WI-21-T06: deleting a person keeps only the opt-out", () => {
  it("removes the person and everything said about them, and still refuses to contact their addresses", async () => {
    const ctx = await dealerTenant();
    const north = await dealer(ctx, "Harbor Kia");
    const south = await dealer(ctx, "Harbor Subaru");
    const page = "https://harborkia.example/staff";
    const person = stored(await staff(ctx, north, page, "Casey Monroe", "General Manager", "Casey.Monroe@harborkia.example"));
    const other = stored(await staff(ctx, south, "https://harborsubaru.example/team", "Casey Monroe", "GM", "casey.monroe@harborkia.example"));
    expect(other.personId).toBe(person.personId);
    const phone = await writeContactPoint(handle.db, ctx, {
      personId: person.personId,
      channel: "phone",
      value: "(714) 555-0142",
      region: "US",
      obtainedVia: "published_on_business_site",
      permittedUses: ["marketing"],
      provenance: externalSource(page),
    });
    const [email] = await handle.db
      .select()
      .from(schema.contactPoints)
      .where(sql`${schema.contactPoints.personId} = ${person.personId} AND ${schema.contactPoints.channel} = 'email'`);
    const consentId = await recordConsent(handle.db, asOperator(ctx), email!.id, {
      action: "grant",
      basis: "express_consent",
      purpose: "marketing",
      channel: "email",
      jurisdiction: "US-CA",
      evidence: { form: "newsletter", typedName: "Casey Monroe" },
      effectiveAt: day(0),
    });
    await recordSuppression(handle.db, ctx, phone.contactPoint.id, { reason: "complaint", evidence: { note: "Casey Monroe asked us to stop calling" }, effectiveAt: day(0) });
    await recordDeliverability(handle.db, ctx, phone.contactPoint.id, { status: "valid", checkedAt: day(0), verifier: "test-verifier" });
    await recordScore(handle.db, ctx, { entityType: "person", entityId: person.personId, scorer: "fit", scorerVersion: "1", value: 0.8, confidence: 0.6, breakdown: { title: "General Manager" } });
    const profile = await saveContract(handle.db, ctx, { kind: "business_profile", data: { name: "Buyer service", businessModel: "b2b", jurisdictions: ["US-CA"] } });
    const audience = await saveContract(handle.db, ctx, {
      kind: "audience_spec",
      data: { name: "Dealers", kind: "organization", businessProfileId: profile.contractId, geography: { regions: ["US"] }, allowedChannels: ["email"], volume: { targetCount: 10 } },
    });
    const lead = await createLead(handle.db, ctx, { audienceSpecId: audience.contractId, organizationId: north, personId: person.personId });
    // A queued candidate that may be the same person.
    const variant = await staff(ctx, north, page, "C. Monroe", "Owner");
    expect(variant.outcome).toBe("review");
    expect(await checkContact(handle.db, ctx, email!.id, "email", "marketing")).toMatchObject({ allowed: true });

    // Only an operator can erase, and only inside their tenant.
    await expect(erasePerson(handle.db, ctx, person.personId)).rejects.toBeInstanceOf(OperatorRequiredError);
    await expect(erasePerson(handle.db, asOperator(await makeTenant(handle)), person.personId)).rejects.toBeInstanceOf(AccessRefusedError);
    const erased = await erasePerson(handle.db, asOperator(ctx), person.personId);
    expect(erased).toEqual({ contactPoints: 2, roles: 2, leads: 1, reviewItems: 1 });

    const count = async (table: string, where = sql`true`) =>
      Number((await handle.db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM ${sql.identifier(table)} WHERE tenant_id = ${ctx.tenantId} AND ${where}`)).rows[0]!.n);
    expect(await count("people")).toBe(0);
    expect(await count("employments")).toBe(0);
    expect(await count("employment_observations")).toBe(0);
    expect(await count("leads")).toBe(0);
    expect(await count("scores")).toBe(0);
    expect(await count("entity_review_items")).toBe(0);
    expect(await count("field_provenance", sql`entity_type IN ('person', 'contact_point', 'employment', 'lead')`)).toBe(0);
    // The organizations and what sources said about them stay.
    expect(await count("organizations")).toBe(2);
    expect(await count("field_provenance", sql`entity_type = 'organization'`)).toBeGreaterThan(0);
    expect(await latestScores(handle.db, ctx, "person", person.personId)).toEqual([]);
    expect(lead.personId).toBe(person.personId);

    // Each address is reduced to its channel and normalized value, with nothing saying whose it was.
    const points = await handle.db.select().from(schema.contactPoints).where(sql`${schema.contactPoints.tenantId} = ${ctx.tenantId}`);
    for (const point of points) expect(point).toMatchObject({ deliverability: "unverified", deliverabilityCheckedAt: null, deliverabilityVerifier: null });
    expect(points.map((point) => [point.channel, point.value, point.normalizedValue, point.personId, point.organizationId, point.obtainedVia, point.permittedUses.length, point.erasedAt !== null]).sort()).toEqual([
      ["email", "casey.monroe@harborkia.example", "casey.monroe@harborkia.example", null, null, "erased", 0, true],
      ["phone", "+17145550142", "+17145550142", null, null, "erased", 0, true],
    ]);
    // The ledgers keep their decisions and dates, without the free text.
    const consents = await handle.db.select().from(schema.consentRecords).where(sql`${schema.consentRecords.id} = ${consentId}`);
    expect(consents[0]).toMatchObject({ action: "grant", basis: "express_consent", evidence: { erased: true }, effectiveAt: day(0) });
    const suppressions = await handle.db.select().from(schema.suppressions).where(sql`${schema.suppressions.tenantId} = ${ctx.tenantId}`);
    expect(suppressions.map((row) => [row.channel, row.reason, row.evidence]).sort()).toEqual([
      ["email", "opt_out", { source: "erasure_request" }],
      ["phone", "complaint", { erased: true }],
      ["phone", "opt_out", { source: "erasure_request" }],
    ]);

    // Nothing personal can be added afterwards. A grant is refused; a later decision to stop is kept without its
    // evidence; a late deliverability result changes nothing and writes no event.
    const typed = { form: "newsletter", typedName: "Casey Monroe" };
    const consent = { purpose: "marketing", channel: "email", jurisdiction: "US-CA", evidence: typed, effectiveAt: day(0) } as const;
    await expect(recordConsent(handle.db, asOperator(ctx), email!.id, { action: "grant", basis: "express_consent", ...consent })).rejects.toMatchObject({
      fieldErrors: [{ path: "action" }],
    });
    const revokedId = await recordConsent(handle.db, ctx, email!.id, { action: "revoke", ...consent });
    const [revoked] = await handle.db.select().from(schema.consentRecords).where(sql`${schema.consentRecords.id} = ${revokedId}`);
    expect(revoked).toMatchObject({ action: "revoke", evidence: { erased: true } });
    const bounceId = await recordSuppression(handle.db, ctx, phone.contactPoint.id, { reason: "bounce", evidence: { note: "Casey Monroe's line is disconnected" }, effectiveAt: day(0) });
    const [bounce] = await handle.db.select().from(schema.suppressions).where(sql`${schema.suppressions.id} = ${bounceId}`);
    expect(bounce).toMatchObject({ reason: "bounce", evidence: { erased: true } });
    const late = await recordDeliverability(handle.db, ctx, phone.contactPoint.id, { status: "invalid", checkedAt: day(0), verifier: "test-verifier" });
    expect(late).toMatchObject({ deliverability: "unverified", deliverabilityCheckedAt: null, deliverabilityVerifier: null });
    expect((await listEvents(handle.db, ctx, { type: "contact_point.verified", subjectId: phone.contactPoint.id })).map((event) => event.payload)).toEqual([{ erased: true }]);
    await expect(
      recordScore(handle.db, ctx, { entityType: "person", entityId: person.personId, scorer: "fit", scorerVersion: "1", value: 0.8, confidence: 0.6, breakdown: {} }),
    ).rejects.toBeInstanceOf(AccessRefusedError);
    await expect(
      recordScore(handle.db, ctx, { entityType: "lead", entityId: lead.id, scorer: "fit", scorerVersion: "1", value: 0.8, confidence: 0.6, breakdown: {} }),
    ).rejects.toBeInstanceOf(AccessRefusedError);

    // A send to either address is still refused, whatever consent said before.
    expect(await checkContact(handle.db, ctx, email!.id, "email", "marketing")).toMatchObject({ allowed: false });
    expect(await checkContact(handle.db, ctx, email!.id, "email", "service")).toMatchObject({ allowed: false });
    expect(await checkContact(handle.db, ctx, phone.contactPoint.id, "phone", "marketing")).toMatchObject({ allowed: false });

    // No event in the tenant still carries the name or either address.
    const everything = JSON.stringify(await handle.db.select().from(schema.events).where(sql`${schema.events.tenantId} = ${ctx.tenantId}`));
    for (const personal of ["Casey", "Monroe", "casey.monroe", "5550142", "555-0142"]) expect(everything).not.toContain(personal);
    const [deleted] = await listEvents(handle.db, ctx, { type: "person.deleted" });
    expect(deleted).toMatchObject({ subjectId: person.personId, payload: { contactPoints: 2, roles: 2, leads: 1, reviewItems: 1 } });

    // Found again on the same page later: nothing is stored, and the address stays opted out.
    expect(await staff(ctx, north, page, "Casey Monroe", "General Manager", "casey.monroe@harborkia.example")).toEqual({ outcome: "erased" });
    expect(await count("people")).toBe(0);
    const rewritten = await writeContactPoint(handle.db, ctx, {
      organizationId: north,
      channel: "email",
      value: "Casey.Monroe@harborkia.example",
      obtainedVia: "published_on_business_site",
      permittedUses: ["marketing"],
      provenance: externalSource(page),
    });
    expect(rewritten).toMatchObject({ created: false, contactPoint: { id: email!.id, value: "casey.monroe@harborkia.example", organizationId: null } });
    expect(await count("field_provenance", sql`entity_type = 'contact_point'`)).toBe(0);
    // Asked a second time, it reports that it was already done; an id that was never here is still refused.
    await expect(erasePerson(handle.db, asOperator(ctx), person.personId)).rejects.toBeInstanceOf(VersionConflictError);
    await expect(erasePerson(handle.db, asOperator(ctx), "7b0c4f0e-5d5e-4e0a-9d59-3f1f5f6f7a10")).rejects.toBeInstanceOf(AccessRefusedError);
    expect(await listEvents(handle.db, ctx, { type: "person.deleted" })).toHaveLength(1);
  });

  it("keeps the colleagues who list a main line that an erased person held", async () => {
    const ctx = await dealerTenant();
    const rooftop = await dealer(ctx, "Summit Honda");
    const page = "https://summithonda.example/staff";
    // The staff page shows the dealership's main line beside every name.
    const listed = (fullName: string, title: string, at: Date = day(0), now: Date = day(1)) =>
      writePerson(
        handle.db,
        ctx,
        {
          fields: from(page, { fullName }, at),
          contactPoints: [{ channel: "phone", value: "(714) 555-0170", region: "US", obtainedVia: "published_on_business_site", permittedUses: ["marketing"], provenance: externalSource(page, at) }],
          role: { organizationId: rooftop, title, source: externalSource(page, at) },
        },
        { now, registry },
      );
    const erin = stored(await listed("Erin Vale", "General Manager"));
    const omar = stored(await listed("Omar Diaz", "Sales Consultant"));
    const priya = stored(await listed("Priya Nair", "General Sales Manager"));
    expect(await erasePerson(handle.db, asOperator(ctx), erin.personId)).toMatchObject({ contactPoints: 1, roles: 1 });

    // The next crawl still recognizes both colleagues, stores a new hire, and marks nobody departed.
    expect(await listed("Omar Diaz", "Sales Consultant", day(5), day(6))).toEqual({ outcome: "merged", personId: omar.personId, employmentId: omar.employmentId });
    expect(await listed("Priya Nair", "General Sales Manager", day(5), day(6))).toEqual({ outcome: "merged", personId: priya.personId, employmentId: priya.employmentId });
    const hire = await listed("Noel Park", "Sales Consultant", day(5), day(6));
    expect(hire).toMatchObject({ outcome: "created" });
    const snapshot = await recordRosterSnapshot(
      handle.db,
      ctx,
      { organizationId: rooftop, source: externalSource(page, day(5)), listed: [omar.employmentId!, priya.employmentId!, stored(hire).employmentId!] },
      { now: day(6) },
    );
    expect(snapshot).toEqual({ departed: [] });
    expect((await accountMap(handle.db, ctx, rooftop))[0]!.people.map((person) => person.fullName).sort()).toEqual(["Noel Park", "Omar Diaz", "Priya Nair"]);

    // The line itself stays as the erasure left it: nobody's, with no source kept, and not to be called.
    const lines = await handle.db.select().from(schema.contactPoints).where(sql`${schema.contactPoints.tenantId} = ${ctx.tenantId}`);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ channel: "phone", personId: null, organizationId: null, obtainedVia: "erased", permittedUses: [] });
    expect(lines[0]!.erasedAt).not.toBeNull();
    const sources = await handle.db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM field_provenance WHERE tenant_id = ${ctx.tenantId} AND entity_type = 'contact_point'`);
    expect(Number(sources.rows[0]!.n)).toBe(0);
    expect(await checkContact(handle.db, ctx, lines[0]!.id, "phone", "marketing")).toMatchObject({ allowed: false });
  });

  it("removes queued candidates who may be the person, whether or not the item names them", async () => {
    const ctx = await dealerTenant();
    const north = await dealer(ctx, "Bayside Kia");
    const south = await dealer(ctx, "Bayside Subaru");
    const southPage = "https://baysidesubaru.example/team";
    const open = async () => (await listOpenReviewItems(handle.db, ctx)).filter((row) => row.entityType === "person");
    // "C. Monroe" is queued against Carl Monroe before Casey Monroe is stored, so the item does not name her.
    const carl = stored(await staff(ctx, south, southPage, "Carl Monroe", "Sales Consultant"));
    const short = await staff(ctx, south, southPage, "C. Monroe", "General Sales Manager");
    expect(short).toMatchObject({ outcome: "review", matchedIds: [carl.personId] });
    const casey = stored(await staff(ctx, north, "https://baysidekia.example/staff", "Casey Monroe", "General Manager", "casey@baysidekia.example"));
    // A question about somebody else stays.
    stored(await staff(ctx, south, southPage, "Dana Reyes", "Controller"));
    const other = await staff(ctx, south, southPage, "D. Reyes", "Sales Consultant");
    if (short.outcome !== "review" || other.outcome !== "review") throw new Error("setup");

    expect(await erasePerson(handle.db, asOperator(ctx), casey.personId)).toMatchObject({ reviewItems: 1 });
    expect((await open()).map((item) => item.id)).toEqual([other.reviewItemId]);
    const kept = JSON.stringify(await handle.db.select().from(schema.entityReviewItems).where(sql`${schema.entityReviewItems.tenantId} = ${ctx.tenantId}`));
    expect(kept).not.toContain("Monroe");
    // If the page still lists a C. Monroe, the next crawl asks again.
    const again = await staff(ctx, south, southPage, "C. Monroe", "General Sales Manager", undefined, day(2), day(3));
    expect(again).toMatchObject({ outcome: "review", matchedIds: [carl.personId] });
    expect(again).not.toMatchObject({ reviewItemId: short.reviewItemId });

    // A candidate queued under a nickname, with the address the person is later stored with: the name rule does
    // not connect "Bob" to "Robert", the address does.
    const bob = stored(await staff(ctx, south, southPage, "Bob Smith", "Sales Consultant", undefined, day(2), day(3)));
    const nickname = await staff(ctx, north, "https://baysidekia.example/staff", "Bob Smith", "Finance Manager", "robert.smith@baysidekia.example", day(2), day(3));
    expect(nickname).toMatchObject({ outcome: "review", matchedIds: [bob.personId] });
    const robert = stored(await staff(ctx, north, "https://baysidekia.example/staff", "Robert Smith", "Finance Manager", "robert.smith@baysidekia.example", day(4), day(5)));
    expect(robert.outcome).toBe("created");
    const items = () => handle.db.select().from(schema.entityReviewItems).where(sql`${schema.entityReviewItems.tenantId} = ${ctx.tenantId}`);
    expect(JSON.stringify(await items())).toContain("robert.smith@baysidekia.example");
    expect(await erasePerson(handle.db, asOperator(ctx), robert.personId)).toMatchObject({ reviewItems: 1 });
    expect(JSON.stringify(await items())).not.toContain("robert.smith@baysidekia.example");
  });

  it("asks an operator about a candidate who may be someone erased, and keeps no copy of one who is", async () => {
    const ctx = await dealerTenant();
    const operator = asOperator(ctx);
    const rooftop = await dealer(ctx, "Summit Subaru");
    const elsewhere = await dealer(ctx, "Summit Mazda");
    const page = "https://summitsubaru.example/staff";
    const people = () => handle.db.select().from(schema.people).where(sql`${schema.people.tenantId} = ${ctx.tenantId}`);
    const items = () => handle.db.select().from(schema.entityReviewItems).where(sql`${schema.entityReviewItems.tenantId} = ${ctx.tenantId}`);
    const open = async () => (await listOpenReviewItems(handle.db, ctx)).filter((row) => row.entityType === "person");

    // Jonathan Ortiz is listed with no address of his own, so after his erasure only his name could give him away.
    const jonathan = stored(await staff(ctx, rooftop, page, "Jonathan Ortiz", "General Manager"));
    await erasePerson(handle.db, operator, jonathan.personId);
    const markers = await handle.db.select().from(schema.erasedPersonMarkers).where(sql`${schema.erasedPersonMarkers.tenantId} = ${ctx.tenantId}`);
    // His name and its seven shortened forms, for the rooftop and for no organization. Nothing in them reads as a name.
    expect(markers.map((row) => row.form).sort()).toEqual([...Array<string>(2).fill("name"), ...Array<string>(14).fill("short")]);
    expect(JSON.stringify(markers)).not.toMatch(/ortiz|jonathan/i);
    expect(markers.every((row) => /^[0-9a-f]{64}$/.test(row.nameHash))).toBe(true);

    // The next crawl lists him again. He is not stored: an operator is asked, once.
    const again = await staff(ctx, rooftop, page, "Jonathan Ortiz", "General Manager", undefined, day(2), day(3));
    expect(again).toMatchObject({ outcome: "review", matchedIds: [] });
    expect(await staff(ctx, rooftop, page, "Jonathan Ortiz", "General Manager", undefined, day(4), day(5))).toEqual(again);
    expect((await open()).map((row) => row.reason)).toEqual(["erased_name"]);
    expect(await people()).toHaveLength(0);
    // A shortened form of the name at that rooftop is asked about too, and so is the bare name with no role.
    const jon = await staff(ctx, rooftop, page, "Jon Ortiz", "Sales Consultant", "jon@summitsubaru.example", day(2), day(3));
    expect(jon).toMatchObject({ outcome: "review", matchedIds: [] });
    expect(await writePerson(handle.db, ctx, { fields: from(page, { fullName: "J. Ortiz" }) }, { now: day(3), registry })).toMatchObject({ outcome: "review" });
    expect((await open()).map((row) => row.reason)).toEqual(["erased_name", "erased_name", "erased_name"]);
    // Another first name there, and the same name at another rooftop, are other people.
    expect(await staff(ctx, rooftop, page, "Jane Ortiz", "Finance Manager", undefined, day(2), day(3))).toMatchObject({ outcome: "created" });
    expect(await staff(ctx, elsewhere, "https://summitmazda.example/staff", "Jonathan Ortiz", "Service Manager", undefined, day(2), day(3))).toMatchObject({ outcome: "created" });

    // The operator says the first one is him. The copy of his name goes, and the answer still holds.
    if (again.outcome !== "review" || jon.outcome !== "review") throw new Error("setup");
    const rejected = await resolvePersonReview(handle.db, operator, again.reviewItemId, { action: "reject" }, { now: day(5), registry });
    expect(rejected).toMatchObject({ status: "rejected", candidate: { erased: true } });
    expect(rejected.candidateKey).toMatch(/^erased:[0-9a-f]{64}$/);
    expect(JSON.stringify((await items()).filter((row) => row.id === again.reviewItemId))).not.toMatch(/ortiz|jonathan/i);
    expect(await staff(ctx, rooftop, page, "Jonathan Ortiz", "General Manager", undefined, day(6), day(7))).toEqual({ outcome: "rejected", reviewItemId: again.reviewItemId });
    // No event says who was asked about.
    expect(JSON.stringify(await listEvents(handle.db, ctx, { limit: 500 }))).not.toMatch(/ortiz/i);

    // The operator says Jon is someone else. He is stored, and his own entries are not asked about again:
    // the same entry, and a new title under his own email. A new title with only the name is.
    const kept = await resolvePersonReview(handle.db, operator, jon.reviewItemId, { action: "create" }, { now: day(5), registry });
    const jonId = kept.resolvedEntityId!;
    expect(await staff(ctx, rooftop, page, "Jon Ortiz", "Sales Consultant", undefined, day(6), day(7))).toMatchObject({ outcome: "merged", personId: jonId });
    expect(await staff(ctx, rooftop, page, "Jon Ortiz", "Sales Manager", "jon@summitsubaru.example", day(8), day(9))).toMatchObject({ outcome: "merged", personId: jonId });
    expect(await staff(ctx, rooftop, page, "Jon Ortiz", "General Manager", undefined, day(10), day(11))).toMatchObject({
      outcome: "review",
      matchedIds: expect.arrayContaining([jonId]),
    });
    expect((await open()).at(-1)).toMatchObject({ reason: "erased_name" });

    // A database opened without the key cannot write or erase people at all, rather than skip the comparison.
    const keyless = openDatabase(inject("databaseUrl"), { max: 1 });
    try {
      await expect(staff(ctx, rooftop, page, "Jon Ortiz", "Sales Consultant", undefined, day(6), day(7), keyless)).rejects.toThrow(/ERASURE_MARKER_KEY/);
      await expect(erasePerson(keyless.db, operator, jonId)).rejects.toThrow(/ERASURE_MARKER_KEY/);
    } finally {
      await keyless.close();
    }
    expect(await getPerson(handle.db, ctx, jonId)).toMatchObject({ fullName: "Jon Ortiz" });
  });

  it("refuses a database handle whose key is not the one the markers were made with", async () => {
    const ctx = await dealerTenant();
    const operator = asOperator(ctx);
    const rooftop = await dealer(ctx, "Lakeside Kia");
    const page = "https://lakesidekia.example/staff";
    const erased = stored(await staff(ctx, rooftop, page, "Marisol Vega", "General Manager"));
    const colleague = stored(await staff(ctx, rooftop, page, "Owen Hart", "Sales Manager"));
    await erasePerson(handle.db, operator, erased.personId);

    // Another process with a different key would hash her name differently and store her again without a word.
    const other = openDatabase(inject("databaseUrl"), { max: 1, erasureMarkerKey: "a-different-key-that-is-long-enough-0123456789" });
    try {
      await expect(staff(ctx, rooftop, page, "Marisol Vega", "General Manager", undefined, day(2), day(3), other)).rejects.toThrow(/ERASURE_MARKER_KEY/);
      await expect(erasePerson(other.db, operator, colleague.personId)).rejects.toThrow(/ERASURE_MARKER_KEY/);
      await expect(createPerson(other.db, ctx, { fields: from(page, { fullName: "Marisol Vega" }) })).rejects.toThrow(/ERASURE_MARKER_KEY/);
    } finally {
      await other.close();
    }
    expect(await getPerson(handle.db, ctx, colleague.personId)).toMatchObject({ fullName: "Owen Hart" });
    expect(await staff(ctx, rooftop, page, "Marisol Vega", "General Manager", undefined, day(2), day(3))).toMatchObject({ outcome: "review" });
  });

  it("remembers every name an erased person was stored under", async () => {
    const ctx = await dealerTenant();
    const operator = asOperator(ctx);
    const rooftop = await dealer(ctx, "Harbor Honda");
    const page = "https://harborhonda.example/staff";
    const robert = stored(await staff(ctx, rooftop, page, "Robert Smithers", "General Manager", "rsmithers@harborhonda.example"));
    // A second page lists him by a nickname with the same email; an operator says it is the same man.
    const bob = await staff(ctx, rooftop, "https://harborhonda.example/about", "Bob Smithers", "General Manager", "rsmithers@harborhonda.example", day(2), day(3));
    if (bob.outcome !== "review") throw new Error(`setup: ${bob.outcome}`);
    await resolvePersonReview(handle.db, operator, bob.reviewItemId, { action: "merge", personId: robert.personId }, { now: day(3), registry });
    await erasePerson(handle.db, operator, robert.personId);

    // Either name with a new address is asked about, not stored.
    expect(await staff(ctx, rooftop, page, "Bob Smithers", "General Manager", "bob@harborhonda.example", day(4), day(5))).toMatchObject({ outcome: "review" });
    expect(await staff(ctx, rooftop, page, "Robert Smithers", "General Manager", "robert@harborhonda.example", day(4), day(5))).toMatchObject({ outcome: "review" });
    const open = (await listOpenReviewItems(handle.db, ctx)).filter((row) => row.entityType === "person");
    expect(open.map((row) => row.reason)).toEqual(["erased_name", "erased_name"]);
    expect(await handle.db.select().from(schema.people).where(sql`${schema.people.tenantId} = ${ctx.tenantId}`)).toHaveLength(0);
  });

  it("does not store an erased person through the plain person write either", async () => {
    const ctx = await dealerTenant();
    const operator = asOperator(ctx);
    const rooftop = await dealer(ctx, "Ridgeline Ford");
    const page = "https://ridgelineford.example/staff";
    const erased = stored(await staff(ctx, rooftop, page, "Teodoro Banks", "General Manager"));
    await erasePerson(handle.db, operator, erased.personId);

    await expect(createPerson(handle.db, ctx, { organizationId: rooftop, fields: from(page, { fullName: "Teodoro Banks" }) })).rejects.toThrow(/erased/);
    await expect(createPerson(handle.db, ctx, { fields: from(page, { fullName: "Teo Banks" }) })).rejects.toThrow(/erased/);
    // Postgres reads an id in capitals as the same row, so it must reach the same marker.
    await expect(createPerson(handle.db, ctx, { organizationId: rooftop.toUpperCase(), fields: from(page, { fullName: "Teodoro Banks" }) })).rejects.toThrow(/erased/);
    await expect(createPerson(handle.db, operator, { organizationId: rooftop, fields: from(page, { fullName: "Teodoro Banks" }) })).rejects.toThrow(/erased/);
    expect(await handle.db.select().from(schema.people).where(sql`${schema.people.tenantId} = ${ctx.tenantId}`)).toHaveLength(0);
    // Another name is stored as before, and a person stored this way with only an organization is remembered there.
    const other = await createPerson(handle.db, ctx, { organizationId: rooftop, fields: from(page, { fullName: "Priya Nair" }) });
    await erasePerson(handle.db, operator, other.id);
    expect(await staff(ctx, rooftop, page, "Priya Nair", "Finance Manager", undefined, day(2), day(3))).toMatchObject({ outcome: "review" });
  });

  it("waits for a writer that holds one of the person's addresses, then removes what it wrote", async () => {
    const ctx = await dealerTenant();
    const rooftop = await dealer(ctx, "Canyon Mazda");
    const page = "https://canyonmazda.example/staff";
    const person = stored(await staff(ctx, rooftop, page, "Lee Ortega", "General Manager", "lee@canyonmazda.example"));
    const [point] = await handle.db.select().from(schema.contactPoints).where(sql`${schema.contactPoints.personId} = ${person.personId}`);
    const provenance = () =>
      handle.db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM field_provenance WHERE tenant_id = ${ctx.tenantId} AND entity_type = 'contact_point'`);

    // A second source for the address is being recorded when the erasure starts.
    let commit!: () => void;
    const mayCommit = new Promise<void>((resolve) => (commit = resolve));
    let wrote!: () => void;
    const written = new Promise<void>((resolve) => (wrote = resolve));
    const writer = handle.db.transaction(async (tx) => {
      await tx.select().from(schema.contactPoints).where(sql`${schema.contactPoints.id} = ${point!.id}`).for("share");
      await insertProvenance(tx, ctx, "contact_point", point!.id, [{ field: "value", value: "Lee@canyonmazda.example", provenance: externalSource("https://canyonmazda.example/contact") }]);
      wrote();
      await mayCommit;
    });
    await written;
    let finished = false;
    const erasure = erasePerson(handle.db, asOperator(ctx), person.personId).then((result) => {
      finished = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(finished).toBe(false);
    commit();
    await writer;
    expect(await erasure).toMatchObject({ contactPoints: 1 });
    expect(Number((await provenance()).rows[0]!.n)).toBe(0);
  });

  it("keeps the ledgers closed to everything except the erasure itself", async () => {
    const ctx = await dealerTenant();
    const rooftop = await dealer(ctx, "Mesa Volvo");
    const person = stored(await staff(ctx, rooftop, "https://mesavolvo.example/staff", "Jo Tan", "General Manager", "jo@mesavolvo.example"));
    const [point] = await handle.db.select().from(schema.contactPoints).where(sql`${schema.contactPoints.personId} = ${person.personId}`);
    await recordSuppression(handle.db, ctx, point!.id, { reason: "opt_out", evidence: { note: "asked by phone" }, effectiveAt: day(0) });
    // Drizzle wraps a database error; the trigger's own message is its cause.
    const refusal = (attempt: Promise<unknown>) =>
      attempt.then(
        () => "accepted",
        (error: { cause?: { message?: string } }) => error.cause?.message ?? String(error),
      );
    const marked = (statement: ReturnType<typeof sql>) =>
      refusal(
        handle.db.transaction(async (tx) => {
          await tx.execute(sql`SET LOCAL marketing.erasing = 'on'`);
          await tx.execute(statement);
        }),
      );
    const plain = (statement: ReturnType<typeof sql>) => refusal(handle.db.execute(statement));
    // Even with the marker set by hand, only the exact change erasure makes gets through.
    expect(await marked(sql`UPDATE suppressions SET reason = 'bounce', evidence = '{"erased": true}' WHERE contact_point_id = ${point!.id}`)).toMatch(/append-only/);
    expect(await marked(sql`UPDATE suppressions SET evidence = '{"note": "changed"}' WHERE contact_point_id = ${point!.id}`)).toMatch(/append-only/);
    expect(await marked(sql`DELETE FROM suppressions WHERE contact_point_id = ${point!.id}`)).toMatch(/append-only/);
    expect(await marked(sql`DELETE FROM events WHERE tenant_id = ${ctx.tenantId}`)).toMatch(/append-only/);
    expect(await plain(sql`DELETE FROM field_provenance WHERE tenant_id = ${ctx.tenantId}`)).toMatch(/append-only/);
    expect(await plain(sql`UPDATE suppressions SET evidence = '{"erased": true}' WHERE contact_point_id = ${point!.id}`)).toMatch(/append-only/);

    // Contract versions cannot be edited or removed, approved or not; approving once is the only change.
    const profile = await saveContract(handle.db, ctx, { kind: "business_profile", data: { name: "Immutable Co", businessModel: "b2b", jurisdictions: ["US-CA"] } });
    const mine = sql`tenant_id = ${ctx.tenantId} AND contract_id = ${profile.contractId}`;
    expect(await plain(sql`UPDATE contract_versions SET data = '{}' WHERE ${mine}`)).toMatch(/immutable/);
    expect(await plain(sql`DELETE FROM contract_versions WHERE ${mine}`)).toMatch(/immutable/);
    await approveContract(handle.db, asOperator(ctx), profile.contractId, 1);
    expect(await plain(sql`UPDATE contract_versions SET approved_by = 'someone else' WHERE ${mine}`)).toMatch(/immutable/);
    expect(await plain(sql`UPDATE contract_versions SET approved_at = NULL WHERE ${mine}`)).toMatch(/immutable/);
  });
});

describe("msf WI-21-T04: one person at two organizations keeps both roles, and a name variant goes to review", () => {
  const listed = (
    ctx: TenantContext,
    organizationId: string,
    page: string,
    fullName: string,
    title: string,
    points: { channel: "phone" | "email" | "social"; value: string }[],
    at: Date = day(0),
    hash?: string,
  ) => {
    const source = { ...externalSource(page, at), ...(hash ? { snapshotHash: snapshotHash(hash) } : {}) };
    return writePerson(
      handle.db,
      ctx,
      {
        fields: [{ field: "fullName", value: fullName, provenance: source }],
        contactPoints: points.map((point) => ({ ...point, region: "US", obtainedVia: "published_on_business_site" as const, permittedUses: ["marketing" as const], provenance: source })),
        role: { organizationId, title, source },
      },
      { now: new Date(at.getTime() + 24 * 60 * 60 * 1000), registry },
    );
  };

  it("asks about a main line shared across rooftops, and about a different address of the person's own", async () => {
    const ctx = await dealerTenant();
    const north = await dealer(ctx, "Crestline Toyota");
    const south = await dealer(ctx, "Crestline Lexus");
    const line = { channel: "phone" as const, value: "(714) 555-0170" };
    // The group's main line is listed at both rooftops. The same name at the other rooftop may be someone else.
    const mike = stored(await listed(ctx, north, "https://crestlinetoyota.example/staff", "Mike Johnson", "General Manager", [line, { channel: "email", value: "mike.johnson@crestlinetoyota.example" }]));
    expect(await listed(ctx, south, "https://crestlinelexus.example/staff", "Mike Johnson", "Sales Consultant", [line])).toMatchObject({
      outcome: "review",
      matchedIds: [mike.personId],
    });
    // At his own rooftop the line and the name are enough, unless the entry carries another email of its own.
    expect(await listed(ctx, north, "https://crestlinetoyota.example/about", "Mike Johnson", "General Manager", [line])).toMatchObject({ outcome: "merged", personId: mike.personId });
    expect(
      await listed(ctx, north, "https://crestlinetoyota.example/team", "Mike Johnson", "General Sales Manager", [line, { channel: "email", value: "mjohnson@elsewhere.example" }]),
    ).toMatchObject({ outcome: "review", matchedIds: [mike.personId] });
  });

  it("asks when a namesake lists another profile on the same network", async () => {
    const ctx = await dealerTenant();
    const rooftop = await dealer(ctx, "Pinecrest Mazda");
    const page = "https://pinecrestmazda.example/staff";
    const dana = stored(await listed(ctx, rooftop, page, "Dana Whitfield", "General Manager", [{ channel: "social", value: "https://www.linkedin.com/in/dana-whitfield-gm" }]));
    // A profile on another network is one more address of hers. Another profile on the same network is not.
    expect(
      await listed(ctx, rooftop, "https://pinecrestmazda.example/about", "Dana Whitfield", "Dealer Principal", [{ channel: "social", value: "https://www.facebook.com/dana.whitfield" }], day(2)),
    ).toMatchObject({ outcome: "merged", personId: dana.personId });
    expect(
      await listed(ctx, rooftop, "https://pinecrestmazda.example/news", "Dana Whitfield", "General Sales Manager", [{ channel: "social", value: "https://www.linkedin.com/in/dana-whitfield-sales" }], day(4)),
    ).toMatchObject({ outcome: "review", matchedIds: [dana.personId] });
  });

  it("reads a retried entry as the same entry when its title is another spelling of a stored role", async () => {
    const ctx = await dealerTenant();
    const rooftop = await dealer(ctx, "Elm Street Nissan");
    const page = "https://elmstreetnissan.example/staff";
    const omar = stored(await listed(ctx, rooftop, page, "Omar Diaz", "GM", [], day(0), "a1"));
    // A later snapshot spells the title out. The taxonomy says it is the same role, so the stored role is reused.
    const spelled = await listed(ctx, rooftop, page, "Omar Diaz", "General Manager", [], day(7), "b2");
    expect(spelled).toEqual({ outcome: "merged", personId: omar.personId, employmentId: omar.employmentId });
    // The step runs again on that snapshot: the same entry, not a second Omar Diaz.
    expect(await listed(ctx, rooftop, page, "Omar Diaz", "General Manager", [], day(7), "b2")).toEqual(spelled);
    // A second entry under another title in that snapshot is still asked about.
    expect(await listed(ctx, rooftop, page, "Omar Diaz", "Sales Consultant", [], day(7), "b2")).toMatchObject({ outcome: "review", matchedIds: [omar.personId] });
  });
});

describe("msf WI-21-T06: deleting a person keeps only the opt-out", () => {
  it("does not give an erased name a role at that organization through the role write", async () => {
    const ctx = await dealerTenant();
    const operator = asOperator(ctx);
    const rooftop = await dealer(ctx, "Bayview Honda");
    const elsewhere = await dealer(ctx, "Bayview Acura");
    const page = "https://bayviewhonda.example/staff";
    const erased = stored(await staff(ctx, rooftop, page, "Leona Marsh", "General Manager"));
    await erasePerson(handle.db, operator, erased.personId);
    // The same name at another rooftop is stored, as before. A role at the first rooftop is the erased person's question.
    const namesake = stored(await staff(ctx, elsewhere, "https://bayviewacura.example/staff", "Leona Marsh", "Sales Consultant", undefined, day(2), day(3)));
    const role = (personId: string, organizationId: string, title: string) =>
      recordRole(handle.db, ctx, { personId, organizationId, title, source: externalSource("https://registry.example/licensees/9", day(4)) }, { now: day(5), registry });
    await expect(role(namesake.personId, rooftop, "General Manager")).rejects.toThrow(/erased/);
    expect(await role(namesake.personId, elsewhere, "General Sales Manager")).toMatchObject({ personId: namesake.personId });
    // Once an operator has said a candidate there is someone else, that person's roles are written as usual.
    const asked = await staff(ctx, rooftop, page, "Leona Marsh", "Dealer Principal", "leona@bayviewhonda.example", day(6), day(7));
    if (asked.outcome !== "review") throw new Error(`setup: ${asked.outcome}`);
    const kept = await resolvePersonReview(handle.db, operator, asked.reviewItemId, { action: "create" }, { now: day(7), registry });
    expect(await role(kept.resolvedEntityId!, rooftop, "General Manager")).toMatchObject({ personId: kept.resolvedEntityId });
  });

  it("erases an email of the person's own that was first stored on the organization", async () => {
    const ctx = await dealerTenant();
    const operator = asOperator(ctx);
    const rooftop = await dealer(ctx, "Foothill Volvo");
    const page = "https://foothillvolvo.example/contact";
    const onOrganization = (value: string) =>
      writeContactPoint(handle.db, ctx, { organizationId: rooftop, channel: "email", value, obtainedVia: "published_on_business_site", permittedUses: ["marketing"], provenance: externalSource(page) });
    const own = await onOrganization("nadia.cole@foothillvolvo.example");
    const team = await onOrganization("sales@foothillvolvo.example");
    const nadia = stored(await staff(ctx, rooftop, "https://foothillvolvo.example/staff", "Nadia Cole", "General Manager", "nadia.cole@foothillvolvo.example", day(2), day(3)));
    stored(await staff(ctx, rooftop, "https://foothillvolvo.example/staff", "Nadia Cole", "General Manager", "sales@foothillvolvo.example", day(2), day(3)));
    // Both stay the organization's while she is stored: who else lists her address is not known yet.
    expect(await getContactPoint(handle.db, ctx, own.contactPoint.id)).toMatchObject({ personId: null, organizationId: rooftop });
    expect(await getContactPoint(handle.db, ctx, team.contactPoint.id)).toMatchObject({ personId: null, organizationId: rooftop });
    await erasePerson(handle.db, operator, nadia.personId);
    expect(await getContactPoint(handle.db, ctx, own.contactPoint.id)).toMatchObject({ personId: null, permittedUses: [] });
    expect((await getContactPoint(handle.db, ctx, own.contactPoint.id)).erasedAt).toBeInstanceOf(Date);
    expect(await checkContact(handle.db, ctx, own.contactPoint.id, "email", "marketing")).toMatchObject({ allowed: false });
    expect((await getContactPoint(handle.db, ctx, team.contactPoint.id)).erasedAt).toBeNull();
  });

  it("keeps an address the organization lists when a colleague is listed with it too", async () => {
    const ctx = await dealerTenant();
    const operator = asOperator(ctx);
    const rooftop = await dealer(ctx, "Hillcrest Mazda");
    const page = "https://hillcrestmazda.example/staff";
    // A small business with one mailbox: its contact page shows it, and so does each staff card.
    const shop = await writeContactPoint(handle.db, ctx, {
      organizationId: rooftop,
      channel: "email",
      value: "hillcrestmazda@mail.example",
      obtainedVia: "published_on_business_site",
      permittedUses: ["marketing"],
      provenance: externalSource("https://hillcrestmazda.example/contact"),
    });
    const al = stored(await staff(ctx, rooftop, page, "Al Reyes", "General Manager", "hillcrestmazda@mail.example", day(2), day(3)));
    const bea = stored(await staff(ctx, rooftop, page, "Bea Stone", "Sales Consultant", "hillcrestmazda@mail.example", day(2), day(3)));
    expect(bea.personId).not.toBe(al.personId);
    await erasePerson(handle.db, operator, al.personId);
    // Bea lists it too, so it was not his alone: it stays, and her entry is still hers.
    expect(await getContactPoint(handle.db, ctx, shop.contactPoint.id)).toMatchObject({ personId: null, organizationId: rooftop, erasedAt: null });
    expect(await staff(ctx, rooftop, page, "Bea Stone", "Sales Consultant", "hillcrestmazda@mail.example", day(9), day(10))).toMatchObject({ outcome: "merged", personId: bea.personId });
    // With him gone she is the only one listed with it, so her erasure reaches it.
    await erasePerson(handle.db, operator, bea.personId);
    expect((await getContactPoint(handle.db, ctx, shop.contactPoint.id)).erasedAt).toBeInstanceOf(Date);
  });

  it("keeps an address the organization lists while a colleague listed with it waits for an operator", async () => {
    const ctx = await dealerTenant();
    const operator = asOperator(ctx);
    const rooftop = await dealer(ctx, "Riverbend Subaru");
    const elsewhere = await dealer(ctx, "Riverbend Audi");
    const page = "https://riverbendsubaru.example/staff";
    const shop = await writeContactPoint(handle.db, ctx, {
      organizationId: rooftop,
      channel: "email",
      value: "riverbendsubaru@mail.example",
      obtainedVia: "published_on_business_site",
      permittedUses: ["marketing"],
      provenance: externalSource("https://riverbendsubaru.example/contact"),
    });
    const cy = stored(await staff(ctx, rooftop, page, "Cy Okafor", "General Manager", "riverbendsubaru@mail.example", day(2), day(3)));
    // Dee Lund is queued, because another Dee Lund works at the other rooftop.
    const other = stored(await staff(ctx, elsewhere, "https://riverbendaudi.example/staff", "Dee Lund", "Sales Consultant"));
    const dee = await staff(ctx, rooftop, page, "Dee Lund", "Sales Consultant", "riverbendsubaru@mail.example", day(2), day(3));
    expect(dee).toMatchObject({ outcome: "review", matchedIds: [other.personId] });
    if (dee.outcome !== "review") throw new Error("setup");
    await erasePerson(handle.db, operator, cy.personId);
    // Her entry lists the mailbox too, so it stays, and so does the question about her.
    expect(await getContactPoint(handle.db, ctx, shop.contactPoint.id)).toMatchObject({ personId: null, organizationId: rooftop, erasedAt: null });
    const kept = await resolvePersonReview(handle.db, operator, dee.reviewItemId, { action: "create" }, { now: day(4), registry });
    expect(kept).toMatchObject({ status: "created" });
    expect(await getPerson(handle.db, ctx, kept.resolvedEntityId!)).toMatchObject({ fullName: "Dee Lund" });
  });

  it("still stores a known colleague of the same name and title after an erased-name candidate was rejected", async () => {
    const ctx = await dealerTenant();
    const operator = asOperator(ctx);
    const rooftop = await dealer(ctx, "Lakeside Kia");
    const page = "https://lakesidekia.example/staff";
    const entry = (email: string | undefined, n: number) => staff(ctx, rooftop, page, "John Smith", "Sales Consultant", email, day(n), day(n + 1));
    const first = stored(await entry("john.smith@lakesidekia.example", 0));
    // A second John Smith in the same job, told apart by his own email and stored by an operator.
    const asked = await entry("jsmith2@lakesidekia.example", 2);
    if (asked.outcome !== "review") throw new Error(`setup: ${asked.outcome}`);
    const second = (await resolvePersonReview(handle.db, operator, asked.reviewItemId, { action: "create" }, { now: day(3), registry })).resolvedEntityId!;
    await erasePerson(handle.db, operator, first.personId);
    // The erased one is listed again with a new email, and an operator says it is him.
    const back = await entry("john@smith.example", 4);
    if (back.outcome !== "review") throw new Error(`setup: ${back.outcome}`);
    await resolvePersonReview(handle.db, operator, back.reviewItemId, { action: "reject" }, { now: day(5), registry });
    // That answer is about the candidate who may be the erased person. The colleague's entry is known to be his.
    const withEmail = await entry("jsmith2@lakesidekia.example", 6);
    expect(withEmail).toMatchObject({ outcome: "merged", personId: second });
    const bare = await entry(undefined, 8);
    expect(bare).toMatchObject({ outcome: "merged", personId: second });
    const snapshot = await recordRosterSnapshot(
      handle.db,
      ctx,
      { organizationId: rooftop, source: externalSource(page, day(8)), listed: [stored(bare).employmentId!] },
      { now: day(9) },
    );
    expect(snapshot.departed).toEqual([]);
    // The rejected candidate stays rejected.
    expect(await entry("john@smith.example", 10)).toEqual({ outcome: "rejected", reviewItemId: back.reviewItemId });
  });

  it("removes a queued candidate listed under a name an operator merged into the erased person", async () => {
    const ctx = await dealerTenant();
    const operator = asOperator(ctx);
    const rooftop = await dealer(ctx, "Canyon Buick");
    const elsewhere = await dealer(ctx, "Canyon GMC");
    const page = "https://canyonbuick.example/staff";
    const items = () => handle.db.select().from(schema.entityReviewItems).where(sql`${schema.entityReviewItems.tenantId} = ${ctx.tenantId}`);
    // Another Bob Smithers works elsewhere, so a Bob Smithers listed here is queued without a link to Robert.
    const other = stored(await staff(ctx, elsewhere, "https://canyongmc.example/staff", "Bob Smithers", "Sales Consultant"));
    const queued = await staff(ctx, rooftop, page, "Bob Smithers", "Sales Consultant", undefined, day(1), day(2));
    expect(queued).toMatchObject({ outcome: "review", matchedIds: [other.personId] });
    const robert = stored(await staff(ctx, rooftop, page, "Robert Smithers", "General Manager", "rsmithers@canyonbuick.example", day(1), day(2)));
    const nickname = await staff(ctx, rooftop, "https://canyonbuick.example/about", "Bob Smithers", "General Manager", "rsmithers@canyonbuick.example", day(3), day(4));
    if (nickname.outcome !== "review" || queued.outcome !== "review") throw new Error("setup");
    await resolvePersonReview(handle.db, operator, nickname.reviewItemId, { action: "merge", personId: robert.personId }, { now: day(4), registry });
    await erasePerson(handle.db, operator, robert.personId);
    // The queued Bob Smithers may be him, so the copy goes; the next crawl asks again.
    expect((await items()).filter((row) => row.id === queued.reviewItemId)).toEqual([]);
    expect(JSON.stringify(await items())).not.toMatch(/smithers/i);
    expect(await getPerson(handle.db, ctx, other.personId)).toMatchObject({ fullName: "Bob Smithers" });
  });

  it("keeps no address in what it remembers of a rejected candidate", async () => {
    const ctx = await dealerTenant();
    const operator = asOperator(ctx);
    const rooftop = await dealer(ctx, "Orchard Jeep");
    const page = "https://orchardjeep.example/staff";
    const erased = stored(await staff(ctx, rooftop, page, "Iris Delgado", "General Manager"));
    await erasePerson(handle.db, operator, erased.personId);
    const again = await staff(ctx, rooftop, page, "Iris Delgado", "General Manager", "iris@orchardjeep.example", day(2), day(3));
    if (again.outcome !== "review") throw new Error(`setup: ${again.outcome}`);
    await resolvePersonReview(handle.db, operator, again.reviewItemId, { action: "reject" }, { now: day(3), registry });
    // The answer is about that name in that role there. Another address on the entry does not ask again, since
    // nothing made from the first address was kept to tell the two apart.
    const rejected = { outcome: "rejected", reviewItemId: again.reviewItemId };
    expect(await staff(ctx, rooftop, page, "Iris Delgado", "General Manager", "iris@orchardjeep.example", day(4), day(5))).toEqual(rejected);
    expect(await staff(ctx, rooftop, page, "Iris Delgado", "General Manager", "idelgado@orchardjeep.example", day(4), day(5))).toEqual(rejected);
    expect(await staff(ctx, rooftop, page, "Iris Delgado", "General Manager", undefined, day(4), day(5))).toEqual(rejected);
    // Another title is another question.
    expect(await staff(ctx, rooftop, page, "Iris Delgado", "Dealer Principal", undefined, day(4), day(5))).toMatchObject({ outcome: "review" });
    expect(await handle.db.select().from(schema.people).where(sql`${schema.people.tenantId} = ${ctx.tenantId}`)).toHaveLength(0);
  });

  it("refuses a score dated in the future", async () => {
    const ctx = await dealerTenant();
    const rooftop = await dealer(ctx, "Summit Ram");
    const score = (computedAt: Date) => recordScore(handle.db, ctx, { entityType: "organization", entityId: rooftop, scorer: "fit", scorerVersion: "1", value: 0.5, confidence: 0.5, breakdown: {}, computedAt });
    await expect(score(new Date(Date.now() + 24 * 60 * 60 * 1000))).rejects.toBeInstanceOf(ValidationError);
    expect(await score(new Date(Date.now() - 60_000))).toMatchObject({ entityId: rooftop });
  });
});
