import { actorSchema, toFieldErrors, type Actor, actorLabel } from "@marketing-agents/core";
import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database, Queryable } from "../client";
import { OperatorRequiredError, ValidationError } from "../errors";
import { tenants } from "../schema";
import { requireOperatorActor, requireTenant, tenantContext, type TenantContext } from "../tenant-context";
import { capUnits, DEFAULT_TENANT_MONTHLY_CAP_USD, fromUnits, lockTenantCosts } from "./costs";
import { recordEvent } from "./events";

// numeric(12, 4) holds at most 99,999,999.9999.
const monthlyCostCapSchema = z.number().nonnegative().max(99_999_999.9999);

export const newTenantSchema = z
  .object({
    slug: z
      .string()
      .trim()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lowercase letters, digits, and single hyphens")
      .max(60),
    name: z.string().trim().min(1).max(200),
    monthlyCostCapUsd: monthlyCostCapSchema.default(DEFAULT_TENANT_MONTHLY_CAP_USD),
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
  // A new tenant comes with a spending cap, so creating one is a person's decision.
  if (who.kind !== "operator") throw new OperatorRequiredError("create a tenant");
  return db.transaction(async (tx) => {
    const existing = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, parsed.data.slug));
    if (existing.length > 0) throw new ValidationError([{ path: "slug", message: "This slug is already in use" }]);
    // A concurrent create can pass the check above; the unique index decides, with the same message.
    const [row] = await tx
      .insert(tenants)
      .values({
        slug: parsed.data.slug,
        name: parsed.data.name,
        monthlyCostCapUsd: fromUnits(capUnits(parsed.data.monthlyCostCapUsd)),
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

/**
 * Turn the tenant's kill switch on or off, recorded as an event. Anything may engage it, since stopping is
 * always safe. Releasing it lets agents spend again, so only an operator can (an admin, in the console).
 */
export async function setKillSwitch(db: Database, ctx: TenantContext, on: boolean): Promise<void> {
  requireTenant(ctx, "setKillSwitch");
  if (!on) requireOperatorActor(ctx, "release the kill switch");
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

export const tenantLimitsSchema = z
  .object({
    monthlyCostCapUsd: monthlyCostCapSchema,
    /** Days one source observation keeps a role active. */
    freshnessDays: z.number().int().min(1).max(3650),
  })
  .strict();

/** Change the tenant's monthly cap and freshness window. An admin action, recorded as an event with the old and new values. */
export async function setTenantLimits(db: Database, ctx: TenantContext, input: z.input<typeof tenantLimitsSchema>): Promise<TenantRow> {
  requireTenant(ctx, "setTenantLimits");
  requireOperatorActor(ctx, "change a tenant's limits");
  const parsed = tenantLimitsSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const next = { monthlyCostCapUsd: fromUnits(capUnits(parsed.data.monthlyCostCapUsd)), freshnessDays: parsed.data.freshnessDays };
  return db.transaction(async (tx) => {
    // The same lock as reserveCost, so every reservation is checked against one cap or the other.
    await lockTenantCosts(tx, ctx.tenantId);
    const [current] = await tx.select().from(tenants).where(eq(tenants.id, ctx.tenantId)).for("update");
    if (!current) throw new ValidationError([{ path: "tenantId", message: "There is no such tenant" }]);
    const [row] = await tx
      .update(tenants)
      .set({ ...next, updatedAt: sql`now()`, version: sql`${tenants.version} + 1` })
      .where(eq(tenants.id, ctx.tenantId))
      .returning();
    await recordEvent(tx, ctx, {
      type: "tenant.limits_changed",
      subjectType: "tenant",
      subjectId: ctx.tenantId,
      payload: { from: { monthlyCostCapUsd: current.monthlyCostCapUsd, freshnessDays: current.freshnessDays }, to: next },
    });
    return row!;
  });
}
