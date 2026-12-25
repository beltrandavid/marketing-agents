import {
  entityTypeRegistry,
  freshSince,
  normalizeTitle,
  provenanceSchema,
  roleKey,
  roleState,
  toFieldErrors,
  type EmploymentStatus,
  type EntityTypeRegistry,
  type RoleObservationKind,
} from "@marketing-agents/core";
import { and, desc, eq, gte, inArray, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Database, Queryable, Transaction } from "../client";
import { refuseFutureTime } from "../clock";
import { ValidationError } from "../errors";
import { canonicalId } from "../ids";
import { employmentObservations, employments, organizations, people, tenants } from "../schema";
import { createdBy, refuse, requireTenant, type TenantContext } from "../tenant-context";
import { getOrganization, getPerson } from "./entities";
import { getEntityType, lockEntityTypes } from "./entity-types";
import { namedLikeErased, verifiedErasureKey } from "./erasure-markers";
import { recordEvent } from "./events";
import { lockPeople } from "./people-lock";
import { insertProvenance } from "./provenance";

/**
 * Roles people hold at organizations (REQ-025) and whether they still hold them (REQ-026). Callers
 * record what a source showed; the status is always recomputed from those observations by `roleState`.
 */

export type EmploymentRow = typeof employments.$inferSelect;

/** An observation is a page or registry entry as fetched, so only external provenance counts. */
export const observationSourceSchema = provenanceSchema.options[0];
export type ObservationSource = z.input<typeof observationSourceSchema>;

export function parseSource(source: unknown, now: Date, path = "source") {
  const parsed = observationSourceSchema.safeParse(source);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error, path));
  refuseFutureTime(parsed.data.retrievedAt, `${path}.retrievedAt`, now);
  // Within the allowed clock difference, an observation from "just ahead" happened now.
  const observedAt = parsed.data.retrievedAt > now ? now : parsed.data.retrievedAt;
  return { ...parsed.data, retrievedAt: observedAt };
}
type ParsedSource = ReturnType<typeof parseSource>;

export { lockPeople };

async function freshnessDays(db: Queryable, tenantId: string): Promise<number> {
  const [tenant] = await db.select({ days: tenants.freshnessDays }).from(tenants).where(eq(tenants.id, tenantId));
  return tenant!.days;
}

async function statusChanged(
  tx: Transaction,
  ctx: TenantContext,
  employmentId: string,
  from: EmploymentStatus | null,
  to: EmploymentStatus,
  reason: RoleObservationKind | "window",
): Promise<void> {
  await recordEvent(tx, ctx, {
    type: "employment.status_changed",
    subjectType: "employment",
    subjectId: employmentId,
    payload: { from, to, reason },
  });
}

/** Add an observation to a role and store the status it leads to. A repeated observation changes nothing. */
async function addObservation(
  tx: Transaction,
  ctx: TenantContext,
  employmentId: string,
  kind: RoleObservationKind,
  source: ParsedSource,
  now: Date,
): Promise<EmploymentRow> {
  const inserted = await tx
    .insert(employmentObservations)
    .values({
      tenantId: ctx.tenantId,
      employmentId,
      kind,
      sourceUrl: source.sourceUrl,
      observedAt: source.retrievedAt,
      snapshotHash: source.snapshotHash,
      createdBy: createdBy(ctx),
    })
    .onConflictDoNothing()
    .returning({ id: employmentObservations.id });
  const where = and(eq(employments.tenantId, ctx.tenantId), eq(employments.id, employmentId));
  const [current] = await tx.select().from(employments).where(where).for("update");
  if (inserted.length === 0) return current!;
  const rows = await tx
    .select()
    .from(employmentObservations)
    .where(and(eq(employmentObservations.tenantId, ctx.tenantId), eq(employmentObservations.employmentId, employmentId)));
  const state = roleState(
    rows.map((row) => ({ kind: row.kind, source: row.sourceUrl, observedAt: row.observedAt })),
    now,
    await freshnessDays(tx, ctx.tenantId),
  );
  const seen = rows.filter((row) => row.kind === "listed").map((row) => row.observedAt.getTime());
  const [row] = await tx
    .update(employments)
    .set({
      status: state.status,
      firstSeenAt: seen.length ? new Date(Math.min(...seen)) : current!.firstSeenAt,
      lastVerifiedAt: state.lastVerifiedAt ?? current!.lastVerifiedAt,
      endedAt: state.endedAt,
      updatedAt: sql`now()`,
      version: sql`${employments.version} + 1`,
    })
    .where(where)
    .returning();
  if (row!.status !== current!.status) await statusChanged(tx, ctx, employmentId, current!.status, row!.status, kind);
  return row!;
}

/** Record that a source lists a person in a role. The caller holds the people lock and has checked both ids. */
export async function insertRole(
  tx: Transaction,
  ctx: TenantContext,
  input: { personId: string; organizationId: string; title: string; source: ParsedSource },
  now: Date,
  registry: EntityTypeRegistry,
): Promise<EmploymentRow> {
  const title = input.title.trim();
  const titleKey = roleKey(title);
  if (!titleKey) throw new ValidationError([{ path: "role.title", message: "A role needs a title" }]);
  // The row is held until this transaction ends. An operator who moves the organization to a more specific type
  // re-reads its roles through the new taxonomy; that update waits for this role, or this read waits for it,
  // so a role cannot be stored under the old type after the re-read has passed.
  const [organization] = await tx
    .select({ entityType: organizations.entityType })
    .from(organizations)
    .where(and(eq(organizations.tenantId, ctx.tenantId), eq(organizations.id, input.organizationId)))
    .for("share");
  await lockEntityTypes(tx, ctx.tenantId, "shared");
  const type = organization?.entityType ? await getEntityType(tx, ctx, organization.entityType, registry) : null;
  const mapped = normalizeTitle(type, title);
  // "GM" on one page and "General Manager" on another are one role when the taxonomy says so.
  const sameRole: SQL[] = [eq(employments.titleKey, titleKey)];
  if (mapped.role) sameRole.push(eq(employments.role, mapped.role));
  const [existing] = await tx
    .select()
    .from(employments)
    .where(
      and(
        eq(employments.tenantId, ctx.tenantId),
        eq(employments.personId, input.personId),
        eq(employments.organizationId, input.organizationId),
        or(...sameRole),
      ),
    )
    .orderBy(desc(employments.lastVerifiedAt))
    .limit(1);
  let id = existing?.id;
  if (!id) {
    // Stored as the observation's own state first; addObservation then applies the rules and this insert's event.
    const { status } = roleState([{ kind: "listed", source: input.source.sourceUrl, observedAt: input.source.retrievedAt }], now, await freshnessDays(tx, ctx.tenantId));
    const [created] = await tx
      .insert(employments)
      .values({
        tenantId: ctx.tenantId,
        personId: input.personId,
        organizationId: input.organizationId,
        rawTitle: title,
        titleKey,
        ...mapped,
        status,
        firstSeenAt: input.source.retrievedAt,
        lastVerifiedAt: input.source.retrievedAt,
        createdBy: createdBy(ctx),
      })
      .returning({ id: employments.id });
    id = created!.id;
    await statusChanged(tx, ctx, id, null, status, "listed");
  }
  await insertProvenance(tx, ctx, "employment", id, [{ field: "title", value: title, provenance: input.source }]);
  return addObservation(tx, ctx, id, "listed", input.source, now);
}

/** Record that a source lists someone already in the store in a role at an organization. */
export async function recordRole(
  db: Database,
  ctx: TenantContext,
  input: { personId: string; organizationId: string; title: string; source: ObservationSource },
  options: { now?: Date; registry?: EntityTypeRegistry } = {},
): Promise<EmploymentRow> {
  requireTenant(ctx, "recordRole");
  const now = options.now ?? new Date();
  const source = parseSource(input.source, now);
  const personId = canonicalId(input.personId, "personId");
  const organizationId = canonicalId(input.organizationId, "organizationId");
  await getPerson(db, ctx, personId);
  await getOrganization(db, ctx, organizationId);
  const markerKey = await verifiedErasureKey(db);
  return db.transaction(async (tx) => {
    await lockPeople(tx, ctx.tenantId);
    // Someone of this person's name may have been erased from this organization. A role there is the question
    // `writePerson` puts to an operator, and this write has nobody to ask, so it is refused unless the person
    // already holds a role there: then an operator has said who they are, or they were never the one erased.
    const [person] = await tx.select({ fullName: people.fullName }).from(people).where(and(eq(people.tenantId, ctx.tenantId), eq(people.id, personId)));
    if (person && (await namedLikeErased(tx, ctx, markerKey, person.fullName, organizationId))) {
      const [held] = await tx
        .select({ id: employments.id })
        .from(employments)
        .where(
          and(
            eq(employments.tenantId, ctx.tenantId),
            eq(employments.personId, personId),
            eq(employments.organizationId, organizationId),
            ne(employments.status, "departed"),
          ),
        )
        .limit(1);
      if (!held) {
        throw new ValidationError([
          { path: "organizationId", message: "Someone of this name was erased here. Use writePerson, which asks an operator whether this is the same person" },
        ]);
      }
    }
    return insertRole(tx, ctx, { ...input, personId, organizationId, source }, now, options.registry ?? entityTypeRegistry);
  });
}

/** Record that a source states a role ended. A source that only names a new employer adds a role instead. */
export async function recordRoleEnded(
  db: Database,
  ctx: TenantContext,
  employmentId: string,
  input: { source: ObservationSource },
  options: { now?: Date } = {},
): Promise<EmploymentRow> {
  requireTenant(ctx, "recordRoleEnded");
  const now = options.now ?? new Date();
  const source = parseSource(input.source, now);
  await getEmployment(db, ctx, employmentId);
  return db.transaction(async (tx) => {
    await lockPeople(tx, ctx.tenantId);
    return addObservation(tx, ctx, employmentId, "ended", source, now);
  });
}

/**
 * Record a new snapshot of a page that lists an organization's people. Roles that this page listed
 * before and that are not in `listed` get an `absent` observation, so they become departed unless
 * another source listed them later. Record the listed roles themselves first, with `recordRole` or
 * `writePerson`. A snapshot that lists nobody is refused: it is more likely a broken page than an empty staff.
 * `unresolved` names the people that a candidate from this snapshot may be while it waits in review (the
 * `matchedIds` of a `review` result): they may well still be listed, so their roles are left as they are.
 */
export async function recordRosterSnapshot(
  db: Database,
  ctx: TenantContext,
  input: { organizationId: string; source: ObservationSource; listed: string[]; unresolved?: string[] },
  options: { now?: Date } = {},
): Promise<{ departed: string[] }> {
  requireTenant(ctx, "recordRosterSnapshot");
  const now = options.now ?? new Date();
  const source = parseSource(input.source, now);
  const listed = [...new Set(input.listed.map((id) => canonicalId(id, "listed")))];
  const unresolved = [...new Set((input.unresolved ?? []).map((id) => canonicalId(id, "unresolved")))];
  if (listed.length === 0) {
    throw new ValidationError([{ path: "listed", message: "A snapshot that lists nobody cannot show that anyone left" }]);
  }
  await getOrganization(db, ctx, input.organizationId);
  return db.transaction(async (tx) => {
    await lockPeople(tx, ctx.tenantId);
    const known = await tx
      .select({ id: employments.id })
      .from(employments)
      .where(
        and(
          eq(employments.tenantId, ctx.tenantId),
          eq(employments.organizationId, input.organizationId),
          inArray(employments.id, listed),
        ),
      );
    if (known.length !== listed.length) {
      throw new ValidationError([{ path: "listed", message: "Every listed role must be stored for this organization first" }]);
    }
    const before = await tx
      .selectDistinct({ id: employments.id, status: employments.status, personId: employments.personId })
      .from(employments)
      .innerJoin(
        employmentObservations,
        and(eq(employmentObservations.tenantId, employments.tenantId), eq(employmentObservations.employmentId, employments.id)),
      )
      .where(
        and(
          eq(employments.tenantId, ctx.tenantId),
          eq(employments.organizationId, input.organizationId),
          eq(employmentObservations.sourceUrl, source.sourceUrl),
          eq(employmentObservations.kind, "listed"),
          lt(employmentObservations.observedAt, source.retrievedAt),
        ),
      );
    const departed: string[] = [];
    for (const role of before) {
      if (listed.includes(role.id) || unresolved.includes(role.personId)) continue;
      const row = await addObservation(tx, ctx, role.id, "absent", source, now);
      if (row.status === "departed" && role.status !== "departed") departed.push(role.id);
    }
    return { departed };
  });
}

export async function getEmployment(db: Queryable, ctx: TenantContext, id: string): Promise<EmploymentRow> {
  requireTenant(ctx, "getEmployment");
  id = canonicalId(id);
  const [row] = await db
    .select()
    .from(employments)
    .where(and(eq(employments.tenantId, ctx.tenantId), eq(employments.id, id)));
  return row ?? refuse(db, ctx, "employment", id, "getEmployment");
}

const SWEEP_BATCH = 500;

/**
 * Store what the passing of time did to one tenant's roles: active ones whose window has passed become
 * unknown, and, if the tenant's window was widened, unknown ones back inside it become active. Each
 * change writes its event, and running it again changes nothing. Returns how many roles changed.
 */
export async function sweepRoleStatus(db: Database, ctx: TenantContext, now = new Date()): Promise<number> {
  requireTenant(ctx, "sweepRoleStatus");
  let changed = 0;
  for (const [from, to] of [["active", "unknown"], ["unknown", "active"]] as const) {
    for (;;) {
      const count = await db.transaction(async (tx) => {
        const cutoff = freshSince(now, await freshnessDays(tx, ctx.tenantId));
        const due = await tx
          .select({ id: employments.id })
          .from(employments)
          .where(
            and(
              eq(employments.tenantId, ctx.tenantId),
              eq(employments.status, from),
              isNull(employments.endedAt),
              to === "unknown" ? lt(employments.lastVerifiedAt, cutoff) : gte(employments.lastVerifiedAt, cutoff),
            ),
          )
          .orderBy(employments.id)
          .limit(SWEEP_BATCH)
          .for("update");
        if (due.length === 0) return 0;
        await tx
          .update(employments)
          .set({ status: to, updatedAt: sql`now()`, version: sql`${employments.version} + 1` })
          .where(and(eq(employments.tenantId, ctx.tenantId), inArray(employments.id, due.map((row) => row.id))));
        for (const { id } of due) await statusChanged(tx, ctx, id, from, to, "window");
        return due.length;
      });
      changed += count;
      if (count < SWEEP_BATCH) break;
    }
  }
  return changed;
}
