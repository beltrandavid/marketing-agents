import { actorSchema, toFieldErrors, type Actor, actorLabel } from "@marketing-agents/core";
import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database, Queryable } from "../client";
import { ValidationError } from "../errors";
import { tenants } from "../schema";
import { requireTenant, tenantContext, type TenantContext } from "../tenant-context";
import { capUnits, fromUnits, lockTenantCosts } from "./costs";
import { recordEvent } from "./events";

export const newTenantSchema = z
  .object({
    slug: z
      .string()
      .trim()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lowercase letters, digits, and single hyphens")
      .max(60),
    name: z.string().trim().min(1).max(200),
    // numeric(12, 4) holds at most 99,999,999.9999.
    monthlyCostCapUsd: z.number().nonnegative().max(99_999_999.9999).optional(),
  })
  .strict();

export type NewTenant = z.input<typeof newTenantSchema>;
export type TenantRow = typeof tenants.$inferSelect;

/**
 * Create a tenant. Tenants are the agency's own records, so this is the one write that takes an
 * actor instead of a tenant context. The creation event goes into the new tenant's log.
 */
export async function createTenant(db: Database, actor: Actor, input: NewTenant): Promise<TenantRow> {
  const parsed = newTenantSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const who = actorSchema.parse(actor);
  return db.transaction(async (tx) => {
    const existing = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, parsed.data.slug));
    if (existing.length > 0) throw new ValidationError([{ path: "slug", message: "This slug is already in use" }]);
    // A concurrent create can pass the check above; the unique index decides, with the same message.
    const [row] = await tx
      .insert(tenants)
      .values({
        slug: parsed.data.slug,
        name: parsed.data.name,
        monthlyCostCapUsd: parsed.data.monthlyCostCapUsd == null ? null : fromUnits(capUnits(parsed.data.monthlyCostCapUsd)),
        createdBy: actorLabel(who),
      })
      .onConflictDoNothing({ target: tenants.slug })
      .returning();
    if (!row) throw new ValidationError([{ path: "slug", message: "This slug is already in use" }]);
    await recordEvent(tx, tenantContext(row!.id, who), {
      type: "tenant.created",
      subjectType: "tenant",
      subjectId: row!.id,
      payload: { slug: row!.slug },
    });
    return row!;
  });
}

export async function listTenants(db: Queryable): Promise<TenantRow[]> {
  return db.select().from(tenants).orderBy(asc(tenants.name));
}

/** The caller's own tenant row. */
export async function getTenant(db: Queryable, ctx: TenantContext): Promise<TenantRow | undefined> {
  requireTenant(ctx, "getTenant");
  const [row] = await db.select().from(tenants).where(eq(tenants.id, ctx.tenantId));
  return row;
}

export async function findTenantBySlug(db: Queryable, slug: string): Promise<TenantRow | undefined> {
  const [row] = await db.select().from(tenants).where(eq(tenants.slug, slug));
  return row;
}

/** Turn the tenant's kill switch on or off. An admin action, recorded as an event. */
export async function setKillSwitch(db: Database, ctx: TenantContext, on: boolean): Promise<void> {
  requireTenant(ctx, "setKillSwitch");
  await db.transaction(async (tx) => {
    // The same lock as reserveCost, so a reservation either sees the switch or commits before it.
    await lockTenantCosts(tx, ctx.tenantId);
    await tx
      .update(tenants)
      .set({ killSwitch: on, updatedAt: sql`now()`, version: sql`${tenants.version} + 1` })
      .where(eq(tenants.id, ctx.tenantId));
    await recordEvent(tx, ctx, {
      type: on ? "kill_switch.engaged" : "kill_switch.released",
      subjectType: "tenant",
      subjectId: ctx.tenantId,
    });
  });
}
