import { toFieldErrors } from "@marketing-agents/core";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Database, Queryable } from "../client";
import { refuseFutureTime } from "../clock";
import { ValidationError, VersionConflictError } from "../errors";
import { leads, people, scores } from "../schema";
import { createdBy, requireTenant, type TenantContext } from "../tenant-context";
import { getLead, getOrganization, getPerson } from "./entities";
import { recordEvent } from "./events";

export type ScoreRow = typeof scores.$inferSelect;

const scoreInputSchema = z
  .object({
    entityType: z.enum(["organization", "person", "lead"]),
    entityId: z.string().uuid(),
    /** Which scorer produced it, such as `fit` or `propensity`. */
    scorer: z.string().regex(/^[a-z][a-z0-9_]*$/),
    scorerVersion: z.string().min(1),
    value: z.number().min(-999.999).max(999.999),
    confidence: z.number().min(0).max(1),
    breakdown: z.record(z.unknown()),
    computedAt: z.date().optional(),
  })
  .strict();

/** Add a score. Earlier ones are kept, so a new scorer version never rewrites what an old one said. */
export async function recordScore(db: Database, ctx: TenantContext, input: z.input<typeof scoreInputSchema>): Promise<ScoreRow> {
  requireTenant(ctx, "recordScore");
  const parsed = scoreInputSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const { entityType, entityId, value, confidence, ...rest } = parsed.data;
  // `latestScores` orders by this time, so a score dated ahead would stay the latest over every later one.
  if (rest.computedAt) refuseFutureTime(rest.computedAt, "computedAt");
  const find = { organization: getOrganization, person: getPerson, lead: getLead }[entityType];
  await find(db, ctx, entityId);
  return db.transaction(async (tx) => {
    // A person or lead can be erased, which also deletes their scores. The row is read again under a lock that
    // erasure waits for, so a score is either in before the erasure removes it or is not written at all.
    if (entityType !== "organization") {
      const table = entityType === "person" ? people : leads;
      const [held] = await tx.select({ id: table.id }).from(table).where(and(eq(table.tenantId, ctx.tenantId), eq(table.id, entityId))).for("share");
      if (!held) throw new VersionConflictError(`That ${entityType} was removed`);
    }
    const [row] = await tx
      .insert(scores)
      .values({
        ...rest,
        tenantId: ctx.tenantId,
        entityType,
        entityId,
        value: value.toFixed(3),
        confidence: confidence.toFixed(3),
        createdBy: createdBy(ctx),
      })
      .returning();
    await recordEvent(tx, ctx, {
      type: "score.recorded",
      subjectType: entityType,
      subjectId: entityId,
      payload: { scorer: rest.scorer, scorerVersion: rest.scorerVersion },
    });
    return row!;
  });
}

/** The latest score each scorer gave an entity. */
export async function latestScores(
  db: Queryable,
  ctx: TenantContext,
  entityType: ScoreRow["entityType"],
  entityId: string,
): Promise<ScoreRow[]> {
  requireTenant(ctx, "latestScores");
  return db
    .selectDistinctOn([scores.scorer])
    .from(scores)
    .where(and(eq(scores.tenantId, ctx.tenantId), eq(scores.entityType, entityType), eq(scores.entityId, entityId)))
    .orderBy(scores.scorer, desc(scores.computedAt), desc(scores.id));
}
