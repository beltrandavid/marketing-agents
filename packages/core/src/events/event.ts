import { z } from "zod";

/** Events are named `<object>.<past-tense verb>`, for example `prospect.qualified` or `action.refused`. */
export const eventTypeSchema = z
  .string()
  .regex(/^[a-z][a-z_]*\.[a-z][a-z_]*$/, "Event types look like object.past_tense_verb");

export const actorKinds = ["operator", "agent", "service", "system"] as const;

/** Who did something: an operator by id, or an agent or service by name and version. */
export const actorSchema = z
  .object({
    kind: z.enum(actorKinds),
    id: z.string().min(1),
    version: z.string().min(1).optional(),
  })
  .strict()
  .refine((actor) => actor.kind === "operator" || actor.version !== undefined, {
    message: "Agents, services, and the system record their version",
    path: ["version"],
  });

export type Actor = z.infer<typeof actorSchema>;

/** Stable text form of an actor for `created_by` columns, such as `agent:discovery@1.2.0` or `operator:<id>`. */
export function actorLabel(actor: Actor): string {
  return actor.version ? `${actor.kind}:${actor.id}@${actor.version}` : `${actor.kind}:${actor.id}`;
}

export const eventInputSchema = z
  .object({
    type: eventTypeSchema,
    subjectType: z.string().min(1).optional(),
    subjectId: z.string().min(1).optional(),
    campaignId: z
      .string()
      .uuid()
      .transform((id) => id.toLowerCase())
      .optional(),
    runId: z
      .string()
      .uuid()
      .transform((id) => id.toLowerCase())
      .optional(),
    payload: z.record(z.unknown()).default({}),
    occurredAt: z.date().optional(),
  })
  .strict();

export type EventInput = z.input<typeof eventInputSchema>;
