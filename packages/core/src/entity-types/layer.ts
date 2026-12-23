import { z } from "zod";

/**
 * The layer format (REQ-028). An industry layer is a reviewed, versioned JSON file in
 * `packages/core/entity-types/`; a tenant layer is an `entity_schema` contract that pins one
 * industry layer version. `resolve.ts` combines them into the fields an entity may carry.
 */

export const entityKinds = ["organization", "person", "lead"] as const;
export type EntityKind = (typeof entityKinds)[number];

export const attributeTypes = ["text", "number", "boolean", "date", "url", "enum", "text_list", "enum_list"] as const;
export type AttributeType = (typeof attributeTypes)[number];

/** Generic job functions, so shared code can group people without knowing any industry's titles. */
export const jobFunctions = [
  "executive",
  "sales",
  "marketing",
  "operations",
  "finance",
  "people",
  "technology",
  "service",
  "events",
  "creative",
  "other",
  "unknown",
] as const;
export type JobFunction = (typeof jobFunctions)[number];

export const seniorities = ["owner", "executive", "director", "manager", "staff", "unknown"] as const;
export type Seniority = (typeof seniorities)[number];

export const decisionRoles = ["decision_maker", "influencer", "user", "unknown"] as const;
export type DecisionRole = (typeof decisionRoles)[number];

const text = z.string().trim().min(1);

/** `industry.type`, such as `weddings.venue`. */
export const entityTypeKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/, "Use an entity type such as weddings.venue");

/** An exact version of a layer, such as `weddings.business@1`. */
export const layerPinSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*@[1-9][0-9]*$/, "Pin an exact version, such as weddings.business@1");

export const attributeKeySchema = z.string().regex(/^[a-z][A-Za-z0-9]*$/, "Use a camelCase key such as guestCapacity");

const hasValues = (type: AttributeType) => type === "enum" || type === "enum_list";

export const attributeFieldSchema = z
  .object({
    key: attributeKeySchema,
    type: z.enum(attributeTypes),
    label: text,
    description: text.optional(),
    /** Allowed values, for `enum` and `enum_list`. */
    values: z.array(text).min(1).optional(),
    required: z.boolean().default(false),
    /** True when the value must come from a cited source, not an operator's own entry. */
    evidenceRequired: z.boolean().default(false),
  })
  .strict()
  .superRefine((field, ctx) => {
    if (hasValues(field.type) && !field.values) {
      ctx.addIssue({ code: "custom", path: ["values"], message: `A field of type ${field.type} lists its allowed values` });
    }
    if (!hasValues(field.type) && field.values) {
      ctx.addIssue({ code: "custom", path: ["values"], message: `A field of type ${field.type} has no list of values` });
    }
    if (field.values && new Set(field.values).size !== field.values.length) {
      ctx.addIssue({ code: "custom", path: ["values"], message: "Allowed values repeat" });
    }
  });
export type AttributeField = z.infer<typeof attributeFieldSchema>;

export const roleSchema = z
  .object({
    /** The industry's own name for the role, which audience specs select. */
    name: text,
    /** Other titles that mean the same role. Matching is exact after normalization; nothing is guessed. */
    titles: z.array(text).default([]),
    function: z.enum(jobFunctions),
    seniority: z.enum(seniorities),
    decisionRole: z.enum(decisionRoles),
  })
  .strict();
export type RoleDefinition = z.infer<typeof roleSchema>;

export const industryLayerSchema = z
  .object({
    key: entityTypeKeySchema,
    version: z.number().int().positive(),
    /** Pinned to an exact version, so a new parent version never changes a published child. */
    parent: layerPinSchema.optional(),
    entity: z.enum(entityKinds),
    label: text,
    description: text.optional(),
    fields: z.array(attributeFieldSchema).default([]),
    roles: z.array(roleSchema).default([]),
    fitCriteria: z
      .array(z.object({ criterion: text, weight: z.number().min(0).max(1), description: text.optional() }).strict())
      .default([]),
  })
  .strict();
export type IndustryLayer = z.infer<typeof industryLayerSchema>;

/** The tenant layer: the data of an `entity_schema` contract. One per tenant and entity type. */
export const entitySchemaSchema = z
  .object({
    name: text,
    /** The industry layer this layer changes. It is also the key a tenant's layer is looked up by. */
    entityType: entityTypeKeySchema,
    /** The exact version of that industry layer. Moving it is the upgrade. */
    industryVersion: z.number().int().positive(),
    addFields: z.array(attributeFieldSchema).default([]),
    hideFields: z.array(attributeKeySchema).default([]),
    requireFields: z.array(attributeKeySchema).default([]),
    valueChanges: z
      .array(z.object({ field: attributeKeySchema, add: z.array(text).default([]), remove: z.array(text).default([]) }).strict())
      .default([]),
  })
  .strict();
export type EntitySchema = z.infer<typeof entitySchemaSchema>;

/** Base fields are real columns. No layer may redefine one, so merging and isolation never depend on configuration. */
export const baseFields: Record<EntityKind, readonly string[]> = {
  organization: ["id", "name", "domain", "website", "registryId", "placeId", "address", "location", "status", "entityType"],
  person: ["id", "fullName", "roleTitle", "organizationId", "status", "entityType"],
  lead: ["id", "stage", "score", "scorerVersion", "nextAction", "audienceSpecId", "organizationId", "personId", "entityType"],
};
