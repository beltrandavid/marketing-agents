import { z } from "zod";
import { entitySchemaSchema, entityTypeKeySchema } from "../entity-types/layer";

/**
 * Shared contracts: the versioned objects that operators and agents create and edit for a tenant.
 * Each schema describes the contract's data. Identity, version, and lifecycle live in the envelope
 * (see `envelope.ts`) and in the database row, never inside the data.
 */

export const contractKinds = ["business_profile", "brand_voice", "audience_spec", "offer", "campaign", "entity_schema"] as const;
export type ContractKind = (typeof contractKinds)[number];

/** Bumped when a schema changes shape; stored with every saved version and every export. */
export const CONTRACT_SCHEMA_VERSION = 1;

const text = z.string().trim().min(1);
const optionalText = z.string().trim().min(1).optional();
const contractId = z.string().uuid();
const usd = z.number().nonnegative().finite();
/** ISO 3166-1 country, optionally with an ISO 3166-2 subdivision, such as `US` or `US-CA`. */
const jurisdiction = z.string().regex(/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/, "Use a code such as US or US-CA");

export const autonomyLevels = ["suggest", "approve_each", "approve_batch", "auto_with_audit"] as const;

export const businessProfileSchema = z
  .object({
    name: text,
    website: z.string().url().optional(),
    description: optionalText,
    businessModel: z.enum(["b2b", "b2c", "b2b_and_b2c"]),
    locations: z
      .array(
        z
          .object({
            label: text,
            city: optionalText,
            region: optionalText,
            country: z.string().regex(/^[A-Z]{2}$/, "Use a two-letter country code"),
            postalCode: optionalText,
          })
          .strict(),
      )
      .default([]),
    serviceAreas: z.array(text).default([]),
    jurisdictions: z.array(jurisdiction).min(1, "Name at least one jurisdiction"),
    regulatedFlags: z.array(text).default([]),
    offerings: z.array(z.object({ name: text, description: optionalText, priceRange: optionalText }).strict()).default([]),
    salesMotion: optionalText,
    averageOrderValueUsd: usd.optional(),
    capacity: optionalText,
    seasonality: optionalText,
    conversionDefinitions: z
      .array(z.object({ name: text, description: text, valueUsd: usd.optional() }).strict())
      .default([]),
    autonomyPreferences: z.record(text, z.enum(autonomyLevels)).default({}),
  })
  .strict();

export const brandVoiceSchema = z
  .object({
    businessProfileId: contractId,
    traits: z.array(text).default([]),
    examples: z
      .array(z.object({ text, rating: z.number().int().min(1).max(5), note: optionalText }).strict())
      .default([]),
    approvedClaims: z.array(z.object({ claim: text, evidenceUrl: z.string().url().optional() }).strict()).default([]),
    bannedClaims: z.array(text).default([]),
    testimonials: z
      .array(
        z
          .object({ quote: text, author: text, permissionScope: z.enum(["public", "outreach", "internal"]) })
          .strict(),
      )
      .default([]),
  })
  .strict();

export const audienceKinds = ["organization", "person", "household", "partner"] as const;
export const channels = ["email", "phone", "postal", "social", "ads"] as const;

const range = z
  .object({ min: z.number().nonnegative().finite().optional(), max: z.number().nonnegative().finite().optional() })
  .strict()
  .refine((value) => value.min === undefined || value.max === undefined || value.min <= value.max, {
    message: "min must not exceed max",
  });

export const audienceSpecSchema = z
  .object({
    name: text,
    kind: z.enum(audienceKinds),
    businessProfileId: contractId,
    description: optionalText,
    firmographics: z
      .object({
        industries: z.array(text).default([]),
        employeeRange: range.optional(),
        revenueRangeUsd: range.optional(),
        keywords: z.array(text).default([]),
      })
      .strict()
      .optional(),
    /** The entity type this audience targets, such as `weddings.venue`. Its role taxonomy defines `roles`. */
    targetEntityType: entityTypeKeySchema.optional(),
    roles: z.array(text).default([]),
    consumerAttributes: z
      .object({ lifeEvents: z.array(text).default([]), interests: z.array(text).default([]), ageRange: range.optional() })
      .strict()
      .optional(),
    geography: z
      .object({
        regions: z.array(text).default([]),
        center: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).strict().optional(),
        radiusKm: z.number().positive().finite().optional(),
      })
      .strict(),
    signals: z.array(text).default([]),
    exclusions: z.array(text).default([]),
    allowedChannels: z.array(z.enum(channels)).min(1, "Allow at least one channel"),
    fitRubric: z
      .array(z.object({ criterion: text, weight: z.number().min(0).max(1), description: optionalText }).strict())
      .default([]),
    requiredEvidence: z.array(text).default([]),
    volume: z.object({ targetCount: z.number().int().positive() }).strict(),
    offerIds: z.array(contractId).default([]),
  })
  .strict();

export const offerSchema = z
  .object({
    name: text,
    businessProfileId: contractId,
    valueProposition: text,
    terms: optionalText,
    callToAction: text,
    leadMagnet: optionalText,
    landingPageUrl: z.string().url().optional(),
    claimsUsed: z.array(text).default([]),
  })
  .strict();

export const campaignSchema = z
  .object({
    name: text,
    businessProfileId: contractId,
    objective: text,
    audienceSpecIds: z.array(contractId).min(1, "Choose at least one audience"),
    offerId: contractId,
    channels: z.array(z.enum(channels)).min(1, "Choose at least one channel"),
    budget: z.object({ totalUsd: usd, dailyUsd: usd.optional() }).strict(),
    utm: z.object({ source: text, medium: text, campaign: text }).strict(),
    status: z.enum(["draft", "active", "paused", "completed"]).default("draft"),
  })
  .strict();

export const contractSchemas = {
  business_profile: businessProfileSchema,
  brand_voice: brandVoiceSchema,
  audience_spec: audienceSpecSchema,
  offer: offerSchema,
  campaign: campaignSchema,
  entity_schema: entitySchemaSchema,
} as const satisfies Record<ContractKind, z.ZodTypeAny>;

export type BusinessProfile = z.infer<typeof businessProfileSchema>;
export type BrandVoice = z.infer<typeof brandVoiceSchema>;
export type AudienceSpec = z.infer<typeof audienceSpecSchema>;
export type Offer = z.infer<typeof offerSchema>;
export type Campaign = z.infer<typeof campaignSchema>;
export type ContractData<K extends ContractKind> = z.infer<(typeof contractSchemas)[K]>;

export const contractKindLabels: Record<ContractKind, string> = {
  business_profile: "Business profile",
  brand_voice: "Brand voice",
  audience_spec: "Audience spec",
  offer: "Offer",
  campaign: "Campaign",
  entity_schema: "Entity type",
};

export interface ContractReference {
  /** Dotted field path inside the contract data, such as `offerIds.0`. */
  path: string;
  kind: ContractKind;
  id: string;
}

/** Which fields of each contract kind point at other contracts, and at which kind. */
export const contractReferenceFields: Record<ContractKind, Record<string, { kind: ContractKind; many: boolean }>> = {
  business_profile: {},
  brand_voice: { businessProfileId: { kind: "business_profile", many: false } },
  audience_spec: {
    businessProfileId: { kind: "business_profile", many: false },
    offerIds: { kind: "offer", many: true },
  },
  // References point one way only (an audience lists its offers; an offer does not list its
  // audiences), so any exported set can be imported in dependency order.
  offer: {
    businessProfileId: { kind: "business_profile", many: false },
  },
  campaign: {
    businessProfileId: { kind: "business_profile", many: false },
    audienceSpecIds: { kind: "audience_spec", many: true },
    offerId: { kind: "offer", many: false },
  },
  entity_schema: {},
};

/** Every reference a contract's data makes to another contract of the same tenant. */
export function contractReferences(kind: ContractKind, data: Record<string, unknown>): ContractReference[] {
  return Object.entries(contractReferenceFields[kind]).flatMap(([field, target]) => {
    const value = data[field];
    if (target.many) {
      return Array.isArray(value)
        ? value.flatMap((id, index) => (typeof id === "string" ? [{ path: `${field}.${index}`, kind: target.kind, id }] : []))
        : [];
    }
    return typeof value === "string" ? [{ path: field, kind: target.kind, id: value }] : [];
  });
}
