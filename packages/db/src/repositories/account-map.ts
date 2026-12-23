import {
  isReachable,
  organizationStatuses,
  type DecisionRole,
  type DeliverabilityStatus,
  type EmploymentStatus,
  type JobFunction,
  type OrganizationStatus,
  type Seniority,
} from "@marketing-agents/core";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database, Queryable } from "../client";
import { ValidationError } from "../errors";
import { canonicalId } from "../ids";
import { organizationRelationships, organizations, relationshipKinds } from "../schema";
import { createdBy, requireTenant, type TenantContext } from "../tenant-context";
import { parseSource, type ObservationSource } from "./employments";
import { getOrganization, type OrganizationRow } from "./entities";
import { recordEvent } from "./events";
import { insertProvenance } from "./provenance";

/** Organizations in relation to each other, and the people at them (REQ-025). */

export type RelationshipKind = (typeof relationshipKinds)[number];

/** Record that a source shows one organization related to another: `from` is `kind` `to`. Repeating it adds the source. */
export async function relateOrganizations(
  db: Database,
  ctx: TenantContext,
  input: { from: string; to: string; kind: RelationshipKind; source: ObservationSource; validFrom?: Date },
): Promise<{ relationshipId: string; created: boolean }> {
  requireTenant(ctx, "relateOrganizations");
  const from = canonicalId(input.from, "from");
  const to = canonicalId(input.to, "to");
  if (from === to) throw new ValidationError([{ path: "to", message: "An organization cannot be related to itself" }]);
  if (!relationshipKinds.includes(input.kind)) throw new ValidationError([{ path: "kind", message: "Unknown kind of relationship" }]);
  const source = parseSource(input.source, new Date());
  await getOrganization(db, ctx, from);
  await getOrganization(db, ctx, to);
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(organizationRelationships)
      .values({
        tenantId: ctx.tenantId,
        fromOrganizationId: from,
        toOrganizationId: to,
        kind: input.kind,
        validFrom: input.validFrom ?? null,
        createdBy: createdBy(ctx),
      })
      .onConflictDoNothing()
      .returning({ id: organizationRelationships.id });
    const [row] = inserted.length
      ? inserted
      : await tx
          .select({ id: organizationRelationships.id })
          .from(organizationRelationships)
          .where(
            and(
              eq(organizationRelationships.tenantId, ctx.tenantId),
              eq(organizationRelationships.fromOrganizationId, from),
              eq(organizationRelationships.toOrganizationId, to),
              eq(organizationRelationships.kind, input.kind),
              isNull(organizationRelationships.validTo),
            ),
          );
    await insertProvenance(tx, ctx, "organization_relationship", row!.id, [{ field: "kind", value: input.kind, provenance: source }]);
    if (inserted.length) {
      await recordEvent(tx, ctx, {
        type: "organization.related",
        subjectType: "organization",
        subjectId: from,
        payload: { kind: input.kind, to },
      });
    }
    return { relationshipId: row!.id, created: inserted.length > 0 };
  });
}

/** Record whether a source, such as a licensing registry, shows an organization open or closed. A late-arriving older source changes nothing. */
export async function recordOrganizationStatus(
  db: Database,
  ctx: TenantContext,
  organizationId: string,
  input: { status: OrganizationStatus; source: ObservationSource },
): Promise<OrganizationRow> {
  requireTenant(ctx, "recordOrganizationStatus");
  organizationId = canonicalId(organizationId, "organizationId");
  if (!organizationStatuses.includes(input.status)) throw new ValidationError([{ path: "status", message: "Unknown status" }]);
  const source = parseSource(input.source, new Date());
  await getOrganization(db, ctx, organizationId);
  return db.transaction(async (tx) => {
    const where = and(eq(organizations.tenantId, ctx.tenantId), eq(organizations.id, organizationId));
    const [current] = await tx.select().from(organizations).where(where).for("update");
    await insertProvenance(tx, ctx, "organization", organizationId, [{ field: "status", value: input.status, provenance: source }]);
    if (current!.statusVerifiedAt && current!.statusVerifiedAt >= source.retrievedAt) return current!;
    const [row] = await tx
      .update(organizations)
      .set({ status: input.status, statusVerifiedAt: source.retrievedAt, updatedAt: sql`now()`, version: sql`${organizations.version} + 1` })
      .where(where)
      .returning();
    if (current!.status !== input.status) {
      await recordEvent(tx, ctx, {
        type: "organization.status_changed",
        subjectType: "organization",
        subjectId: organizationId,
        payload: { from: current!.status, to: input.status },
      });
    }
    return row!;
  });
}

export interface AccountMapContact {
  id: string;
  channel: string;
  value: string;
  deliverability: DeliverabilityStatus;
  /** False once a check or a bounce showed the address does not work. */
  reachable: boolean;
  /** True when any suppression is recorded. Whether it may be used is still `checkContact`'s decision. */
  suppressed: boolean;
}

export interface AccountMapRole {
  employmentId: string;
  /** The title as the source wrote it. */
  title: string;
  /** The taxonomy's name for it, or null when the title matches none. */
  role: string | null;
  function: JobFunction;
  seniority: Seniority;
  decisionRole: DecisionRole;
  status: EmploymentStatus;
  lastVerifiedAt: Date;
}

export interface AccountMapPerson {
  personId: string;
  fullName: string;
  roles: AccountMapRole[];
  contactPoints: AccountMapContact[];
}

export interface AccountMapOrganization {
  id: string;
  name: string;
  entityType: string | null;
  address: string | null;
  status: OrganizationStatus;
  /** 0 for the organization asked for, 1 for the ones it is parent of, and so on. */
  depth: number;
  parentId: string | null;
  contactPoints: AccountMapContact[];
  people: AccountMapPerson[];
}

const MAX_DEPTH = 10;

/**
 * An organization, every organization below it through current `parent_of` links, and the people at
 * each with their roles and contact points. One query; each level of a group is one organization in
 * the result, so people at the group itself are its own and not a rooftop's.
 */
export async function accountMap(
  db: Queryable,
  ctx: TenantContext,
  organizationId: string,
  options: { includeDeparted?: boolean; decisionRole?: DecisionRole } = {},
): Promise<AccountMapOrganization[]> {
  requireTenant(ctx, "accountMap");
  organizationId = canonicalId(organizationId, "organizationId");
  await getOrganization(db, ctx, organizationId);
  const contacts = (owner: ReturnType<typeof sql>) => sql`
    coalesce((
      SELECT json_agg(json_build_object(
        'id', c.id, 'channel', c.channel, 'value', c.value, 'deliverability', c.deliverability,
        'suppressed', EXISTS (SELECT 1 FROM suppressions s WHERE s.tenant_id = c.tenant_id AND s.contact_point_id = c.id)
      ) ORDER BY c.channel, c.value)
      FROM contact_points c
      WHERE c.tenant_id = ${ctx.tenantId} AND ${owner}
    ), '[]'::json)`;
  const result = await db.execute<Record<string, unknown>>(sql`
    WITH RECURSIVE tree AS (
      SELECT ${organizationId}::uuid AS id, NULL::uuid AS parent_id, 0 AS depth, ARRAY[${organizationId}::uuid] AS path
      UNION ALL
      SELECT r.to_organization_id, r.from_organization_id, t.depth + 1, t.path || r.to_organization_id
      FROM tree t
      JOIN organization_relationships r
        ON r.tenant_id = ${ctx.tenantId} AND r.from_organization_id = t.id AND r.kind = 'parent_of' AND r.valid_to IS NULL
        AND (r.valid_from IS NULL OR r.valid_from <= now())
      WHERE t.depth < ${MAX_DEPTH} AND NOT r.to_organization_id = ANY (t.path)
    ),
    -- An organization reached by two routes appears once, at its shortest distance.
    members AS (SELECT DISTINCT ON (id) id, parent_id, depth FROM tree ORDER BY id, depth, parent_id),
    roles AS (
      SELECT e.organization_id, e.person_id, json_agg(json_build_object(
        'employmentId', e.id, 'title', e.raw_title, 'role', e.role, 'function', e.function, 'seniority', e.seniority,
        'decisionRole', e.decision_role, 'status', e.status, 'lastVerifiedAt', e.last_verified_at
      ) ORDER BY e.status, e.last_verified_at DESC, e.id) AS roles
      FROM employments e
      JOIN members m ON m.id = e.organization_id
      WHERE e.tenant_id = ${ctx.tenantId}
        ${options.includeDeparted ? sql`` : sql`AND e.status <> 'departed'`}
        ${options.decisionRole ? sql`AND e.decision_role = ${options.decisionRole}` : sql``}
      GROUP BY e.organization_id, e.person_id
    )
    SELECT o.id, o.name, o.entity_type AS "entityType", o.address, o.status, m.depth, m.parent_id AS "parentId",
      ${contacts(sql`c.organization_id = o.id AND c.person_id IS NULL`)} AS "contactPoints",
      coalesce((
        SELECT json_agg(json_build_object(
          'personId', p.id, 'fullName', p.full_name, 'roles', r.roles, 'contactPoints', ${contacts(sql`c.person_id = p.id`)}
        ) ORDER BY p.normalized_name, p.id)
        FROM roles r
        JOIN people p ON p.tenant_id = ${ctx.tenantId} AND p.id = r.person_id
        WHERE r.organization_id = o.id
      ), '[]'::json) AS people
    FROM members m
    JOIN organizations o ON o.tenant_id = ${ctx.tenantId} AND o.id = m.id
    ORDER BY m.depth, o.name, o.id`);
  type Row = Omit<AccountMapOrganization, "contactPoints" | "people"> & {
    contactPoints: Omit<AccountMapContact, "reachable">[];
    people: (Omit<AccountMapPerson, "roles" | "contactPoints"> & {
      roles: (Omit<AccountMapRole, "lastVerifiedAt"> & { lastVerifiedAt: string })[];
      contactPoints: Omit<AccountMapContact, "reachable">[];
    })[];
  };
  const reach = (point: Omit<AccountMapContact, "reachable">) => ({ ...point, reachable: isReachable(point.deliverability) });
  return (result.rows as unknown as Row[]).map((row) => ({
    ...row,
    contactPoints: row.contactPoints.map(reach),
    people: row.people.map((person) => ({
      ...person,
      roles: person.roles.map((role) => ({ ...role, lastVerifiedAt: new Date(role.lastVerifiedAt) })),
      contactPoints: person.contactPoints.map(reach),
    })),
  }));
}
