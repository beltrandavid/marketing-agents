import {
  entityTypeRegistry,
  isNameVariant,
  normalizePersonName,
  personGeneration,
  personMatchKey,
  roleKey,
  type EntityTypeRegistry,
  type SourcedField,
} from "@marketing-agents/core";
import { and, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import type { Database, Transaction } from "../client";
import { ValidationError, VersionConflictError } from "../errors";
import { canonicalId } from "../ids";
import { contactPoints, employments, entityReviewItems, erasedPersonMarkers, events, fieldProvenance, people } from "../schema";
import { createdBy, refuse, requireOperatorActor, requireTenant, type TenantContext } from "../tenant-context";
import { insertRole, lockPeople, parseSource, type ObservationSource } from "./employments";
import { ERASED_NAME, erasedCandidateKey, markersFor, namedLikeErased, verifiedErasureKey } from "./erasure-markers";
import {
  getOrganization,
  getPerson,
  insertContactPoint,
  isOwnAddress,
  LISTED_ADDRESS,
  parseContactPoint,
  personNames,
  type ContactPointInput,
  type ReviewItemRow,
} from "./entities";
import { applyEntityType } from "./entity-types";
import { recordEvent } from "./events";
import { fieldValue, insertProvenance, parseFields, reviveDates, reviveProvenance } from "./provenance";

/**
 * People, resolved across sources (REQ-003, REQ-025). One person can hold roles at several
 * organizations, so roles live in `employments`; an uncertain match goes to the review queue.
 */

export interface WritePersonInput {
  entityType?: string;
  /** Sourced fields, `fullName` at least. */
  fields: unknown;
  /** The person's own addresses. A shared inbox or a main line belongs to the organization, not here. */
  contactPoints?: Omit<ContactPointInput, "personId" | "organizationId">[];
  /** A role the source lists the person in. */
  role?: { organizationId: string; title: string; source: ObservationSource };
}

export type PersonWriteResult =
  | { outcome: "created" | "merged"; personId: string; employmentId: string | null }
  /**
   * Waiting for an operator. `matchedIds` are the stored people the candidate may be: pass them to
   * `recordRosterSnapshot` as `unresolved`, so a person who may still be on the page is not marked departed.
   */
  | { outcome: "review"; reviewItemId: string; matchedIds: string[] }
  /** An operator already rejected this same candidate, so nothing was stored or queued again. */
  | { outcome: "rejected"; reviewItemId: string }
  /** One of the candidate's own addresses belongs to someone who asked to be erased, so nothing was stored. */
  | { outcome: "erased" };

interface Candidate {
  entityType?: string;
  fields: SourcedField[];
  fullName: string;
  points: ReturnType<typeof parseContactPoint>[];
  role?: { organizationId: string; title: string; source: ReturnType<typeof parseSource> };
}

function parseCandidate(ctx: TenantContext, input: WritePersonInput, now: Date): Candidate {
  const fields = parseFields(ctx, input.fields, ["fullName"]);
  const fullName = fieldValue(fields, "fullName")!;
  if (!normalizePersonName(fullName)) throw new ValidationError([{ path: "fields.fullName", message: "That is not a name" }]);
  return {
    entityType: input.entityType,
    fields,
    fullName,
    // The owner is set once the person is known; any id satisfies the shape until then.
    points: (input.contactPoints ?? []).map((point, index) =>
      parseContactPoint({ ...point, personId: "00000000-0000-4000-8000-000000000000" }, `contactPoints.${index}`),
    ),
    role: input.role && {
      organizationId: canonicalId(input.role.organizationId, "role.organizationId"),
      title: input.role.title,
      source: parseSource(input.role.source, now, "role.source"),
    },
  };
}

type Match =
  | { action: "create" }
  | { action: "erased" }
  /** `by` says what settled it: an address only that person reads, or the name with a role or a shared address. */
  | { action: "merge"; personId: string; by: "address" | "name" }
  | { action: "review"; reason: string; matchedIds: string[] };

const personal = isOwnAddress;

type OwnPoint = { channel: string; normalizedValue: string };

/** Where two addresses of one's own cannot both be one person's: any two emails, or two profiles on one network. */
const ownAddressGroup = (point: OwnPoint) => {
  if (point.channel !== "social") return point.channel;
  try {
    return `social:${new URL(point.normalizedValue).host}`;
  } catch {
    return "social:";
  }
};

/**
 * Whether the candidate lists an address of its own where the stored person holds a different one: another
 * email, or another profile on the same network. A profile on a network the person has none on is one more
 * address of theirs.
 */
function ownAddressConflict(held: OwnPoint[], listed: OwnPoint[]): boolean {
  const mine = new Map<string, Set<string>>();
  for (const point of held.filter(personal)) mine.set(ownAddressGroup(point), (mine.get(ownAddressGroup(point)) ?? new Set()).add(point.normalizedValue));
  return listed.filter(personal).some((point) => {
    const values = mine.get(ownAddressGroup(point));
    return values !== undefined && !values.has(point.normalizedValue);
  });
}

/** The addresses a stored person holds. */
const pointsOf = (tx: Transaction, ctx: TenantContext, personId: string) =>
  tx
    .select({ channel: contactPoints.channel, normalizedValue: contactPoints.normalizedValue })
    .from(contactPoints)
    .where(and(eq(contactPoints.tenantId, ctx.tenantId), eq(contactPoints.personId, personId)));

/**
 * What makes a later sighting the same candidate as an earlier one: the name, the organization and title it was
 * listed under, a generational suffix if the name has one, and its own addresses. An open review item with this key is reused, and an operator's decision
 * on one is applied to the next sighting, so the same question is asked once.
 */
function candidateKey(candidate: Candidate): string {
  const own = candidate.points.filter(personal).map((point) => `${point.channel}:${point.normalizedValue}`);
  return [
    normalizePersonName(candidate.fullName),
    candidate.role?.organizationId ?? "",
    candidate.role ? roleKey(candidate.role.title) : "",
    // "Jim Koons Jr." is not the candidate "Jim Koons" was. The first part stays the bare name: erase_person reads it.
    ...(personGeneration(candidate.fullName) ? [`generation:${personGeneration(candidate.fullName)}`] : []),
    ...[...new Set(own)].sort(),
  ].join("|");
}

/** Whether the key says more than the name: a role it was listed in, or an address of its own. */
const isSpecific = (candidate: Candidate) => Boolean(candidate.role) || candidate.points.some(personal);

type ListedRole = NonNullable<Candidate["role"]>;
type HeldRole = { id: string; personId: string; titleKey: string };

/**
 * Whether the same snapshot of the same page already listed this person under another title, and not under
 * this one: two entries of one name, so possibly two people (or one person listed twice), which the page alone
 * cannot settle. A role the person already holds under this title does not answer it: only what this snapshot
 * listed does, which is the same entry written again. The titles are read as the snapshot gave them, from each
 * role's sourced titles, and not from the role's stored title: "General Manager" is stored on a role first
 * seen as "GM" when the taxonomy says they are one, and the entry written again must still read as itself.
 * `roles` are the roles held at the organization the candidate is listed at.
 */
async function listedTwice(tx: Transaction, ctx: TenantContext, personId: string, role: ListedRole, roles: HeldRole[]): Promise<boolean> {
  const held = roles.filter((row) => row.personId === personId);
  if (held.length === 0) return false;
  const listed = await tx
    .select({ value: fieldProvenance.value })
    .from(fieldProvenance)
    .where(
      and(
        eq(fieldProvenance.tenantId, ctx.tenantId),
        eq(fieldProvenance.entityType, "employment"),
        inArray(fieldProvenance.entityId, held.map((row) => row.id)),
        eq(fieldProvenance.field, "title"),
        eq(fieldProvenance.sourceUrl, role.source.sourceUrl),
        eq(fieldProvenance.snapshotHash, role.source.snapshotHash),
      ),
    );
  const titles = new Set(listed.map((row) => (typeof row.value === "string" ? roleKey(row.value) : "")));
  return titles.size > 0 && !titles.has(roleKey(role.title));
}

/**
 * Who a candidate is. The same email or social profile under a matching name is the same person. So is the one
 * person of that name with a role at the same organization, unless their own addresses differ or the same page
 * lists the name twice. Everything else that looks close is for a person to decide, and so are two names that
 * differ only by a generational suffix ("Jim Koons" and "Jim Koons Jr."): they may be a parent and a child.
 */
async function matchPerson(tx: Transaction, ctx: TenantContext, candidate: Candidate): Promise<Match> {
  const name = normalizePersonName(candidate.fullName);
  const generation = personGeneration(candidate.fullName);
  const sameGeneration = (other: string) => personGeneration(other) === generation;
  const sameName = (other: string) => normalizePersonName(other) === name && sameGeneration(other);

  if (candidate.points.length > 0) {
    const held = await tx
      .select({
        channel: contactPoints.channel,
        normalizedValue: contactPoints.normalizedValue,
        erasedAt: contactPoints.erasedAt,
        personId: people.id,
        fullName: people.fullName,
      })
      .from(contactPoints)
      .leftJoin(people, and(eq(people.tenantId, contactPoints.tenantId), eq(people.id, contactPoints.personId)))
      .where(
        and(
          eq(contactPoints.tenantId, ctx.tenantId),
          or(...candidate.points.map((point) => and(eq(contactPoints.channel, point.channel), eq(contactPoints.normalizedValue, point.normalizedValue)))),
        ),
      );
    // An erased address only one person reads refuses the write: the name was not kept, so there is no telling
    // whether this candidate is the person who asked to be deleted. An erased main line, postal address or team
    // mailbox says nothing about who the candidate is, since colleagues list it too: it stays erased and opted
    // out (`insertContactPoint` stores nothing on it), and the rest of the candidate is matched as usual.
    if (held.some((row) => row.erasedAt && personal(row))) return { action: "erased" };
    const holders = new Map<string, { matches: boolean; personal: boolean }>();
    for (const row of held) {
      if (!row.personId) continue;
      const own = personal(row);
      const matches = sameName(row.fullName!) || (own && sameGeneration(row.fullName!) && isNameVariant(row.fullName!, candidate.fullName));
      const before = holders.get(row.personId);
      holders.set(row.personId, { matches: matches || (before?.matches ?? false), personal: own || (before?.personal ?? false) });
    }
    const relevant = [...holders].filter(([, holder]) => holder.personal || holder.matches);
    if (relevant.length === 1 && relevant[0]![1].matches) {
      const [personId, holder] = relevant[0]!;
      // A main line or team mailbox under the same name is the same person, unless this snapshot of the page
      // lists the name twice: colleagues share such an address, so it does not make two entries one person.
      if (!holder.personal) {
        // Nor does it settle who the candidate is when the entry carries an address of its own that differs
        // from the person's, or lists the name at an organization the person has no role at: a group's main
        // line is listed at every rooftop, and two people of one name can work at two of them.
        if (ownAddressConflict(await pointsOf(tx, ctx, personId), candidate.points)) {
          return { action: "review", reason: "contact_point_conflict", matchedIds: [personId] };
        }
        if (candidate.role) {
          const roles = await tx
            .select({ id: employments.id, personId: employments.personId, titleKey: employments.titleKey })
            .from(employments)
            .where(
              and(eq(employments.tenantId, ctx.tenantId), eq(employments.organizationId, candidate.role.organizationId), eq(employments.personId, personId)),
            );
          if (roles.length === 0) return { action: "review", reason: "same_name_only", matchedIds: [personId] };
          if (await listedTwice(tx, ctx, personId, candidate.role, roles)) return { action: "review", reason: "same_name_same_page", matchedIds: [personId] };
        }
      }
      return { action: "merge", personId, by: holder.personal ? "address" : "name" };
    }
    if (relevant.length > 0) return { action: "review", reason: "contact_point_conflict", matchedIds: relevant.map(([id]) => id) };
  }

  const close = (
    await tx
      .select({ id: people.id, fullName: people.fullName })
      .from(people)
      .where(and(eq(people.tenantId, ctx.tenantId), eq(people.matchKey, personMatchKey(candidate.fullName))))
    // The bare names are compared as well: `isNameVariant` needs two words, and "Prince" and "Prince Jr." are close.
  ).filter((row) => normalizePersonName(row.fullName) === name || isNameVariant(row.fullName, candidate.fullName));
  if (close.length === 0) return { action: "create" };
  const same = close.filter((row) => sameName(row.fullName));
  let reason = same.length > 0 ? "same_name_only" : "name_variant";
  if (candidate.role && same.length > 0) {
    // Others of the same name elsewhere in the tenant do not matter: the one who works here is the one listed here.
    const roles = await tx
      .select({ id: employments.id, personId: employments.personId, titleKey: employments.titleKey, status: employments.status })
      .from(employments)
      .where(
        and(
          eq(employments.tenantId, ctx.tenantId),
          eq(employments.organizationId, candidate.role.organizationId),
          inArray(employments.personId, same.map((row) => row.id)),
        ),
      );
    const titleKey = roleKey(candidate.role.title);
    const here = [...new Set(roles.map((role) => role.personId))];
    // Two people of one name at one organization are told apart by the title they are listed under. A title one
    // of them held and left does not count: the entry may be them returning, or the other one in a new role.
    const titled = [...new Set(roles.filter((role) => role.titleKey === titleKey && role.status !== "departed").map((role) => role.personId))];
    const personId = here.length === 1 ? here[0]! : titled.length === 1 ? titled[0]! : undefined;
    if (personId) {
      const otherAddress = ownAddressConflict(await pointsOf(tx, ctx, personId), candidate.points);
      const twice = await listedTwice(tx, ctx, personId, candidate.role, roles);
      if (!otherAddress && !twice) return { action: "merge", personId, by: "name" };
      if (twice) reason = "same_name_same_page";
    }
  }
  return { action: "review", reason, matchedIds: close.map((row) => row.id) };
}

/**
 * Whether a merge is an entry already known to be the stored person's: matched by an address only they read, or
 * listed under a title they hold. Such an entry is not asked about again because someone of the name was erased.
 */
async function isKnownEntry(tx: Transaction, ctx: TenantContext, candidate: Candidate, match: Match): Promise<boolean> {
  if (match.action !== "merge") return false;
  if (match.by === "address") return true;
  if (!candidate.role) return false;
  const [held] = await tx
    .select({ id: employments.id })
    .from(employments)
    .where(
      and(
        eq(employments.tenantId, ctx.tenantId),
        eq(employments.organizationId, candidate.role.organizationId),
        eq(employments.personId, match.personId),
        eq(employments.titleKey, roleKey(candidate.role.title)),
        ne(employments.status, "departed"),
      ),
    )
    .limit(1);
  return Boolean(held);
}

/** Store a candidate on a person, new or existing, with every source kept. */
async function storePerson(
  tx: Transaction,
  ctx: TenantContext,
  candidate: Candidate,
  personId: string | undefined,
  now: Date,
  registry: EntityTypeRegistry,
): Promise<{ personId: string; employmentId: string | null }> {
  let id = personId;
  if (id) {
    const where = and(eq(people.tenantId, ctx.tenantId), eq(people.id, id));
    const [target] = await tx.select().from(people).where(where).for("update");
    if (!target) throw new ValidationError([{ path: "personId", message: "That person is not in this tenant" }]);
    const typed = await applyEntityType(tx, ctx, "person", target, { entityType: candidate.entityType, fields: candidate.fields, overwrite: false }, registry);
    await tx.update(people).set({ ...typed, updatedAt: sql`now()`, version: sql`${people.version} + 1` }).where(where);
  } else {
    const typed = await applyEntityType(
      tx,
      ctx,
      "person",
      { entityType: null, attributes: {} },
      { entityType: candidate.entityType, fields: candidate.fields, overwrite: true },
      registry,
    );
    const [row] = await tx
      .insert(people)
      .values({ tenantId: ctx.tenantId, ...personNames(candidate.fullName), ...typed, createdBy: createdBy(ctx) })
      .returning({ id: people.id });
    id = row!.id;
  }
  await insertProvenance(tx, ctx, "person", id, candidate.fields);
  for (const point of candidate.points) await insertContactPoint(tx, ctx, { ...point, personId: id, organizationId: undefined });
  const role = candidate.role ? await insertRole(tx, ctx, { ...candidate.role, personId: id }, now, registry) : null;
  await recordEvent(tx, ctx, { type: personId ? "person.merged" : "person.created", subjectType: "person", subjectId: id });
  return { personId: id, employmentId: role?.id ?? null };
}

/** Write a person from one source, with their addresses and the role the source lists, in one transaction. */
export async function writePerson(
  db: Database,
  ctx: TenantContext,
  input: WritePersonInput,
  options: { now?: Date; registry?: EntityTypeRegistry } = {},
): Promise<PersonWriteResult> {
  requireTenant(ctx, "writePerson");
  const now = options.now ?? new Date();
  const candidate = parseCandidate(ctx, input, now);
  const markerKey = await verifiedErasureKey(db);
  if (candidate.role) await getOrganization(db, ctx, candidate.role.organizationId);
  return db.transaction(async (tx): Promise<PersonWriteResult> => {
    await lockPeople(tx, ctx.tenantId);
    let match = await matchPerson(tx, ctx, candidate);
    if (match.action === "erased") {
      await recordEvent(tx, ctx, { type: "person.refused", payload: { reason: "erased" } });
      return { outcome: "erased" };
    }
    // Someone of this name was erased from this organization, and the name is all that is left to go by: an
    // operator decides whether the candidate is that person, unless the entry is already known to be another's.
    if ((await namedLikeErased(tx, ctx, markerKey, candidate.fullName, candidate.role?.organizationId ?? null)) && !(await isKnownEntry(tx, ctx, candidate, match))) {
      match = { action: "review", reason: ERASED_NAME, matchedIds: match.action === "merge" ? [match.personId] : match.action === "review" ? match.matchedIds : [] };
    }
    if (match.action !== "create") {
      // The same candidate seen before: wait on the open item, or apply what an operator decided about it. This
      // comes before an automatic merge too, so a page that lists two entries in another order cannot merge
      // them while the question is open or after it was answered.
      const key = candidateKey(candidate);
      const [earlier] = await tx
        .select()
        .from(entityReviewItems)
        .where(
          and(
            eq(entityReviewItems.tenantId, ctx.tenantId),
            eq(entityReviewItems.entityType, "person"),
            // A rejected candidate who may be an erased person is kept under a hash of the name, organization
            // and title it was listed under, not under its key. That answer is about such a candidate only: an
            // entry known to be a stored colleague's has the same name and title, and is not looked up by it.
            // With no organization the hash would stand for the name alone across the tenant, so that answer is
            // not carried over and the question is asked again.
            inArray(
              entityReviewItems.candidateKey,
              candidate.role && match.action === "review" && match.reason === ERASED_NAME ? [key, erasedCandidateKey(markerKey, ctx.tenantId, key)] : [key],
            ),
          ),
        )
        .orderBy(desc(entityReviewItems.createdAt), desc(entityReviewItems.id))
        .limit(1);
      if (earlier?.status === "open") {
        // People stored since the question was asked may be the candidate too. They are added to the item, so
        // an operator can pick them and the roster snapshot does not mark them departed while it waits.
        const matchedIds = [...new Set([...earlier.matchedIds, ...(match.action === "merge" ? [match.personId] : match.matchedIds)])];
        if (matchedIds.length > earlier.matchedIds.length) {
          await tx
            .update(entityReviewItems)
            .set({ matchedIds })
            .where(and(eq(entityReviewItems.tenantId, ctx.tenantId), eq(entityReviewItems.id, earlier.id)));
        }
        return { outcome: "review", reviewItemId: earlier.id, matchedIds };
      }
      // A bare name, with no role and no address of its own, is not enough to carry an answer to the next
      // candidate of that name: an answer about one "Pat Kim" says nothing about another.
      if (earlier && isSpecific(candidate)) {
        if (earlier.status === "rejected") return { outcome: "rejected", reviewItemId: earlier.id };
        if (earlier.resolvedEntityId) {
          const [decided] = await tx
            .select({ id: people.id })
            .from(people)
            .where(and(eq(people.tenantId, ctx.tenantId), eq(people.id, earlier.resolvedEntityId)));
          if (decided) {
            const stored = await storePerson(tx, ctx, candidate, decided.id, now, options.registry ?? entityTypeRegistry);
            return { outcome: "merged", ...stored };
          }
        }
      }
    }
    if (match.action === "review") {
      const [item] = await tx
        .insert(entityReviewItems)
        .values({
          tenantId: ctx.tenantId,
          entityType: "person",
          reason: match.reason,
          candidate: input,
          candidateKey: candidateKey(candidate),
          matchedIds: match.matchedIds,
          createdBy: createdBy(ctx),
        })
        .returning({ id: entityReviewItems.id });
      await recordEvent(tx, ctx, {
        type: "person.review_queued",
        subjectType: "entity_review_item",
        subjectId: item!.id,
        payload: { reason: match.reason, matchedIds: match.matchedIds },
      });
      return { outcome: "review", reviewItemId: item!.id, matchedIds: match.matchedIds };
    }
    const stored = await storePerson(tx, ctx, candidate, match.action === "merge" ? match.personId : undefined, now, options.registry ?? entityTypeRegistry);
    return { outcome: match.action === "merge" ? "merged" : "created", ...stored };
  });
}

/** Resolve a queued person: merge them into one of the matches, create them as someone new, or reject the item. */
export async function resolvePersonReview(
  db: Database,
  ctx: TenantContext,
  itemId: string,
  decision: { action: "merge"; personId: string } | { action: "create" } | { action: "reject" },
  options: { now?: Date; registry?: EntityTypeRegistry } = {},
): Promise<ReviewItemRow> {
  requireTenant(ctx, "resolvePersonReview");
  // Whether two records are one person is for a person to decide, and a merge cannot be undone.
  requireOperatorActor(ctx, "resolve a queued match");
  itemId = canonicalId(itemId, "itemId");
  const now = options.now ?? new Date();
  const where = and(eq(entityReviewItems.tenantId, ctx.tenantId), eq(entityReviewItems.id, itemId));
  const [item] = await db.select().from(entityReviewItems).where(where);
  if (!item) return refuse(db, ctx, "entity_review_item", itemId, "resolvePersonReview");
  if (item.entityType !== "person") throw new ValidationError([{ path: "itemId", message: "This item is about an organization" }]);
  const mergeInto = decision.action === "merge" ? canonicalId(decision.personId, "personId") : undefined;
  if (mergeInto && !item.matchedIds.includes(mergeInto)) {
    throw new ValidationError([{ path: "personId", message: "Merge only into one of the matched people" }]);
  }
  const markerKey = await verifiedErasureKey(db);
  return db.transaction(async (tx) => {
    await lockPeople(tx, ctx.tenantId);
    // Re-read under the lock: another operator may have resolved it, or an erasure removed it.
    const [current] = await tx.select().from(entityReviewItems).where(where).for("update");
    if (!current || current.status !== "open") {
      throw new VersionConflictError(`Review item ${itemId} is already ${current?.status ?? "removed"}`);
    }
    let personId: string | null = null;
    if (decision.action !== "reject") {
      const candidate = parseCandidate(ctx, reviveCandidate(current.candidate), now);
      if ((await matchPerson(tx, ctx, candidate)).action === "erased") {
        throw new ValidationError([{ path: "itemId", message: "This person asked to be erased; reject the item" }]);
      }
      personId = (await storePerson(tx, ctx, candidate, mergeInto, now, options.registry ?? entityTypeRegistry)).personId;
    }
    const status = decision.action === "merge" ? "merged" : decision.action === "create" ? "created" : "rejected";
    // Rejecting a candidate who may be an erased person says they are that person, or nobody to keep. The copy
    // of their name and addresses goes, and the answer is kept under a hash of the name, organization and title
    // so it still holds. No address goes into that hash (REQ-026 keeps none, hashed or not).
    const redacted =
      status === "rejected" && current.reason === ERASED_NAME && current.candidateKey
        ? { candidate: { erased: true }, candidateKey: erasedCandidateKey(markerKey, ctx.tenantId, current.candidateKey) }
        : {};
    const [updated] = await tx
      .update(entityReviewItems)
      .set({ status, resolvedEntityId: personId, resolvedBy: createdBy(ctx), resolvedAt: sql`now()`, ...redacted })
      .where(where)
      .returning();
    await recordEvent(tx, ctx, {
      type: "person.review_resolved",
      subjectType: "entity_review_item",
      subjectId: itemId,
      payload: { status, personId },
    });
    return updated!;
  });
}

/** A stored candidate with its JSON dates turned back into dates. */
function reviveCandidate(stored: unknown): WritePersonInput {
  const candidate = stored as WritePersonInput;
  return {
    ...candidate,
    fields: reviveDates(candidate.fields),
    contactPoints: candidate.contactPoints?.map((point) => ({ ...point, provenance: reviveProvenance(point.provenance) })),
    role: candidate.role && { ...candidate.role, source: reviveProvenance(candidate.role.source) },
  };
}

export interface ErasureResult {
  contactPoints: number;
  roles: number;
  leads: number;
  reviewItems: number;
}

/**
 * Honor a person's deletion request. The database function `erase_person` (migration 0006) removes the
 * person, their roles, leads, scores, provenance, and review items, blanks what the ledgers said about
 * them, and leaves each of their addresses as a bare normalized value with an opt-out, so they are not
 * contacted again if a source shows the address later. It cannot be undone, so only an operator may ask.
 */
export async function erasePerson(db: Database, ctx: TenantContext, personId: string): Promise<ErasureResult> {
  requireTenant(ctx, "erasePerson");
  requireOperatorActor(ctx, "erase a person");
  personId = canonicalId(personId, "personId");
  const [existing] = await db.select({ id: people.id }).from(people).where(and(eq(people.tenantId, ctx.tenantId), eq(people.id, personId)));
  if (!existing) {
    // Asked twice: the first erasure left its event, so this is not a refusal. Anyone else's id still is.
    const [deleted] = await db
      .select({ id: events.id })
      .from(events)
      .where(and(eq(events.tenantId, ctx.tenantId), eq(events.type, "person.deleted"), eq(events.subjectType, "person"), eq(events.subjectId, personId)))
      .limit(1);
    if (deleted) throw new VersionConflictError(`Person ${personId} was already erased`);
    await getPerson(db, ctx, personId);
  }
  const markerKey = await verifiedErasureKey(db);
  return db.transaction(async (tx) => {
    await lockPeople(tx, ctx.tenantId);
    // Before the name goes, leave what will recognize it: keyed hashes of the name and its shortened forms, for
    // each organization the person had a role at and for none. A later candidate with that name there goes to
    // an operator instead of being stored. If the function finds nobody to erase, these roll back with it.
    const [person] = await tx
      .select({ fullName: people.fullName, organizationId: people.organizationId })
      .from(people)
      .where(and(eq(people.tenantId, ctx.tenantId), eq(people.id, personId)));
    if (person) {
      const roles = await tx
        .selectDistinct({ organizationId: employments.organizationId })
        .from(employments)
        .where(and(eq(employments.tenantId, ctx.tenantId), eq(employments.personId, personId)));
      // Every name they were stored under: a record merged in by an operator may have used another one.
      const sourced = await tx
        .select({ value: fieldProvenance.value })
        .from(fieldProvenance)
        .where(
          and(
            eq(fieldProvenance.tenantId, ctx.tenantId),
            eq(fieldProvenance.entityType, "person"),
            eq(fieldProvenance.entityId, personId),
            eq(fieldProvenance.field, "fullName"),
          ),
        );
      const names = [person.fullName, ...sourced.map((row) => row.value).filter((value): value is string => typeof value === "string")];
      const places = [...roles.map((role) => role.organizationId), ...(person.organizationId ? [person.organizationId] : [])];
      const markers = markersFor(markerKey, ctx.tenantId, names, places);
      if (markers.length > 0) await tx.insert(erasedPersonMarkers).values(markers).onConflictDoNothing();
      // Queued candidates that carry a key: an open one may be a colleague, and a rejected one may be this person.
      const queued = await tx
        .select({ id: entityReviewItems.id, status: entityReviewItems.status, candidateKey: entityReviewItems.candidateKey })
        .from(entityReviewItems)
        .where(
          and(
            eq(entityReviewItems.tenantId, ctx.tenantId),
            eq(entityReviewItems.entityType, "person"),
            inArray(entityReviewItems.status, ["open", "rejected"]),
            isNotNull(entityReviewItems.candidateKey),
          ),
        );
      const named = (key: string, among: string[]) => {
        const listed = key.split("|")[0]!;
        return among.some((name) => normalizePersonName(name) === listed || isNameVariant(name, listed));
      };
      // An address of their own that an organization listed first stayed the organization's. It becomes theirs
      // now, so the erasure reaches it, unless someone of another name was listed with it too, stored or waiting
      // for an operator: then it is a mailbox the business shares, and it stays.
      const listed = await tx
        .selectDistinct({ value: fieldProvenance.value })
        .from(fieldProvenance)
        .where(
          and(
            eq(fieldProvenance.tenantId, ctx.tenantId),
            eq(fieldProvenance.entityType, "person"),
            eq(fieldProvenance.entityId, personId),
            eq(fieldProvenance.field, LISTED_ADDRESS),
          ),
        );
      const addresses = listed.map((row) => row.value).filter((value): value is string => typeof value === "string");
      if (addresses.length > 0) {
        const alsoListed = await tx
          .selectDistinct({ value: fieldProvenance.value })
          .from(fieldProvenance)
          .where(
            and(
              eq(fieldProvenance.tenantId, ctx.tenantId),
              eq(fieldProvenance.entityType, "person"),
              ne(fieldProvenance.entityId, personId),
              eq(fieldProvenance.field, LISTED_ADDRESS),
              inArray(sql`${fieldProvenance.value} #>> '{}'`, addresses),
            ),
          );
        const waiting = queued.filter((item) => item.status === "open" && !named(item.candidateKey!, names)).flatMap((item) => item.candidateKey!.split("|").slice(3));
        const shared = new Set<unknown>([...alsoListed.map((row) => row.value), ...waiting]);
        for (const address of addresses.filter((value) => !shared.has(value))) {
          const colon = address.indexOf(":");
          await tx
            .update(contactPoints)
            .set({ personId, version: sql`${contactPoints.version} + 1` })
            .where(
              and(
                eq(contactPoints.tenantId, ctx.tenantId),
                eq(contactPoints.channel, address.slice(0, colon) as typeof contactPoints.$inferSelect.channel),
                eq(contactPoints.normalizedValue, address.slice(colon + 1)),
                isNull(contactPoints.personId),
                isNull(contactPoints.erasedAt),
              ),
            );
        }
      }
      // `erase_person` removes queued candidates listed under the person's current name, since one may have
      // been queued before they were stored. It does not know the other names, so those go here, by the same
      // rule: an open or rejected item whose candidate has that name or a shortened or longer form of it.
      const current = normalizePersonName(person.fullName);
      const others = names.filter((name) => normalizePersonName(name) !== current);
      const theirs = queued.filter((item) => named(item.candidateKey!, others));
      if (theirs.length > 0) {
        await tx.delete(entityReviewItems).where(and(eq(entityReviewItems.tenantId, ctx.tenantId), inArray(entityReviewItems.id, theirs.map((item) => item.id))));
      }
    }
    const result = await tx.execute<{ erased: ErasureResult | null }>(
      sql`SELECT erase_person(${ctx.tenantId}::uuid, ${personId}::uuid, ${createdBy(ctx)}) AS erased`,
    );
    const erased = result.rows[0]!.erased;
    if (!erased) throw new VersionConflictError(`Person ${personId} was already erased`);
    await recordEvent(tx, ctx, { type: "person.deleted", subjectType: "person", subjectId: personId, payload: { ...erased } });
    return erased;
  });
}
