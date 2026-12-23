import {
  entityTypeRegistry,
  isNameVariant,
  normalizePersonName,
  personMatchKey,
  type EntityTypeRegistry,
  type SourcedField,
} from "@marketing-agents/core";
import { and, eq, or, sql } from "drizzle-orm";
import type { Database, Transaction } from "../client";
import { ValidationError, VersionConflictError } from "../errors";
import { canonicalId } from "../ids";
import { contactPoints, employments, entityReviewItems, people } from "../schema";
import { createdBy, refuse, requireOperatorActor, requireTenant, type TenantContext } from "../tenant-context";
import { insertRole, lockPeople, parseSource, type ObservationSource } from "./employments";
import {
  getOrganization,
  getPerson,
  insertContactPoint,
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
  | { outcome: "review"; reviewItemId: string; matchedIds: string[] }
  /** One of the addresses belongs to someone who asked to be erased, so nothing was stored. */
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

type Match = { action: "create" } | { action: "erased" } | { action: "merge"; personId: string } | { action: "review"; reason: string; matchedIds: string[] };

/**
 * Who a candidate is. The same email or social profile under a matching name is the same person. So is the
 * same name at the same organization, unless their addresses differ. Everything else that looks close is for a
 * person to decide. A shared phone or postal address proves nothing on its own, since colleagues share those.
 */
async function matchPerson(tx: Transaction, ctx: TenantContext, candidate: Candidate): Promise<Match> {
  const name = normalizePersonName(candidate.fullName);
  const sameName = (other: string) => normalizePersonName(other) === name;
  const personal = (channel: string) => channel === "email" || channel === "social";

  if (candidate.points.length > 0) {
    const held = await tx
      .select({ channel: contactPoints.channel, erasedAt: contactPoints.erasedAt, personId: people.id, fullName: people.fullName })
      .from(contactPoints)
      .leftJoin(people, and(eq(people.tenantId, contactPoints.tenantId), eq(people.id, contactPoints.personId)))
      .where(
        and(
          eq(contactPoints.tenantId, ctx.tenantId),
          or(...candidate.points.map((point) => and(eq(contactPoints.channel, point.channel), eq(contactPoints.normalizedValue, point.normalizedValue)))),
        ),
      );
    if (held.some((row) => row.erasedAt && personal(row.channel))) return { action: "erased" };
    const holders = new Map<string, { matches: boolean; personal: boolean }>();
    for (const row of held) {
      if (!row.personId) continue;
      const matches = sameName(row.fullName!) || (personal(row.channel) && isNameVariant(row.fullName!, candidate.fullName));
      const before = holders.get(row.personId);
      holders.set(row.personId, { matches: matches || (before?.matches ?? false), personal: personal(row.channel) || (before?.personal ?? false) });
    }
    const relevant = [...holders].filter(([, holder]) => holder.personal || holder.matches);
    if (relevant.length === 1 && relevant[0]![1].matches) return { action: "merge", personId: relevant[0]![0] };
    if (relevant.length > 0) return { action: "review", reason: "contact_point_conflict", matchedIds: relevant.map(([id]) => id) };
  }

  const close = (
    await tx
      .select({ id: people.id, fullName: people.fullName })
      .from(people)
      .where(and(eq(people.tenantId, ctx.tenantId), eq(people.matchKey, personMatchKey(candidate.fullName))))
  ).filter((row) => sameName(row.fullName) || isNameVariant(row.fullName, candidate.fullName));
  if (close.length === 0) return { action: "create" };
  const same = close.filter((row) => sameName(row.fullName));
  if (close.length === 1 && same.length === 1 && candidate.role) {
    const personId = same[0]!.id;
    const [colleague] = await tx
      .select({ id: employments.id })
      .from(employments)
      .where(
        and(eq(employments.tenantId, ctx.tenantId), eq(employments.personId, personId), eq(employments.organizationId, candidate.role.organizationId)),
      )
      .limit(1);
    if (colleague) {
      const emails = await tx
        .select({ id: contactPoints.id })
        .from(contactPoints)
        .where(and(eq(contactPoints.tenantId, ctx.tenantId), eq(contactPoints.personId, personId), eq(contactPoints.channel, "email")))
        .limit(1);
      const otherEmail = emails.length > 0 && candidate.points.some((point) => point.channel === "email");
      if (!otherEmail) return { action: "merge", personId };
    }
  }
  return {
    action: "review",
    reason: same.length > 0 ? "same_name_only" : "name_variant",
    matchedIds: close.map((row) => row.id),
  };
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
  if (candidate.role) await getOrganization(db, ctx, candidate.role.organizationId);
  return db.transaction(async (tx): Promise<PersonWriteResult> => {
    await lockPeople(tx, ctx.tenantId);
    const match = await matchPerson(tx, ctx, candidate);
    if (match.action === "erased") {
      await recordEvent(tx, ctx, { type: "person.refused", payload: { reason: "erased" } });
      return { outcome: "erased" };
    }
    if (match.action === "review") {
      const [item] = await tx
        .insert(entityReviewItems)
        .values({
          tenantId: ctx.tenantId,
          entityType: "person",
          reason: match.reason,
          candidate: input,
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
    const [updated] = await tx
      .update(entityReviewItems)
      .set({ status, resolvedEntityId: personId, resolvedBy: createdBy(ctx), resolvedAt: sql`now()` })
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
  await getPerson(db, ctx, personId);
  return db.transaction(async (tx) => {
    await lockPeople(tx, ctx.tenantId);
    const result = await tx.execute<{ erased: ErasureResult | null }>(
      sql`SELECT erase_person(${ctx.tenantId}::uuid, ${personId}::uuid, ${createdBy(ctx)}) AS erased`,
    );
    const erased = result.rows[0]!.erased;
    if (!erased) throw new VersionConflictError(`Person ${personId} was already erased`);
    await recordEvent(tx, ctx, { type: "person.deleted", subjectType: "person", subjectId: personId, payload: { ...erased } });
    return erased;
  });
}
