import { z } from "zod";

/**
 * Deterministic consent decision. The gateway calls this before every send, and Discovery before
 * spending enrichment credits. There is no override argument: agents cannot bypass it.
 *
 * The legal meaning of each basis was drafted from model knowledge and must be verified before
 * the gateway (WI-09) relies on it; see the kickoff's Constraints and risks.
 */

export const contactChannels = ["email", "phone", "postal", "social", "form"] as const;
export type ContactChannel = (typeof contactChannels)[number];

/** `marketing` covers commercial messages, including first-touch outreach; `service` covers replies to a contact's own request. */
export const contactPurposes = ["marketing", "service"] as const;
export type ContactPurpose = (typeof contactPurposes)[number];

export const consentBases = [
  "express_consent",
  "implied_existing_relationship",
  "implied_conspicuous_publication",
  "legitimate_interest",
  "inquiry",
] as const;
export type ConsentBasis = (typeof consentBases)[number];

/** Implied bases lapse, so a grant on one of them must carry an expiry. */
export const expiringBases: readonly ConsentBasis[] = ["implied_existing_relationship", "implied_conspicuous_publication", "inquiry"];

export const suppressionReasons = ["opt_out", "bounce", "complaint", "existing_customer", "operator"] as const;
export type SuppressionReason = (typeof suppressionReasons)[number];

export const consentRecordInputSchema = z
  .object({
    action: z.enum(["grant", "revoke"]),
    basis: z.enum(consentBases).optional(),
    purpose: z.enum(contactPurposes),
    channel: z.enum(contactChannels),
    jurisdiction: z.string().regex(/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/),
    evidence: z.record(z.unknown()).refine((value) => Object.keys(value).length > 0, "Evidence is required"),
    effectiveAt: z.date(),
    expiresAt: z.date().nullable().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.action === "grant" && !value.basis) {
      ctx.addIssue({ code: "custom", path: ["basis"], message: "A grant needs a basis" });
    }
    if (value.action === "revoke" && value.basis) {
      ctx.addIssue({ code: "custom", path: ["basis"], message: "A revocation has no basis" });
    }
    if (value.action === "grant" && value.basis && expiringBases.includes(value.basis) && !value.expiresAt) {
      ctx.addIssue({ code: "custom", path: ["expiresAt"], message: "An implied basis needs an expiry" });
    }
    if (value.expiresAt && value.expiresAt <= value.effectiveAt) {
      ctx.addIssue({ code: "custom", path: ["expiresAt"], message: "Expiry must be after the effective time" });
    }
  });

export type ConsentRecordInput = z.infer<typeof consentRecordInputSchema>;

export interface ConsentRecordView {
  action: "grant" | "revoke";
  basis: ConsentBasis | null;
  purpose: ContactPurpose;
  channel: ContactChannel;
  effectiveAt: Date;
  expiresAt: Date | null;
  recordedAt: Date;
  /** Insertion order in the ledger; breaks ties between records with the same times. */
  sequence: number;
}

export interface SuppressionView {
  channel: ContactChannel;
  reason: SuppressionReason;
  effectiveAt: Date;
  /** When the ledger stored it. A suppression blocks from this time even if its effectiveAt is later. */
  recordedAt: Date;
}

export interface ContactPointView {
  channel: ContactChannel;
  permittedUses: readonly ContactPurpose[];
}

export type ContactDecision =
  | { allowed: true; basis: ConsentBasis }
  | {
      allowed: false;
      reason: "channel_mismatch" | "use_not_permitted" | "suppressed" | "no_consent" | "revoked" | "expired";
      detail?: string;
    };

export interface ConsentState {
  contactPoint: ContactPointView;
  consents: readonly ConsentRecordView[];
  suppressions: readonly SuppressionView[];
}

/**
 * When a stop (a revocation or suppression) starts to block: its stated effective time, or the time
 * we recorded it if that came first. A writer's clock slip or time zone error cannot postpone a stop.
 */
const stopsFrom = (record: { effectiveAt: Date; recordedAt: Date }) =>
  Math.min(record.effectiveAt.getTime(), record.recordedAt.getTime());

/**
 * Records are ordered by the ledger sequence, which is the order we recorded them, never by the
 * effectiveAt the writer supplied. So a revocation recorded after a grant always wins, even when it is
 * backdated to the day the person asked, and only a grant recorded after the last revocation counts.
 * effectiveAt stays as evidence and still decides when a grant starts and when a stop may begin early.
 */
export function canContact(state: ConsentState, channel: ContactChannel, purpose: ContactPurpose, at: Date): ContactDecision {
  const { contactPoint } = state;
  if (contactPoint.channel !== channel) return { allowed: false, reason: "channel_mismatch" };
  if (!contactPoint.permittedUses.includes(purpose)) return { allowed: false, reason: "use_not_permitted" };
  const now = at.getTime();

  const suppression = state.suppressions.find(
    (entry) => entry.channel === channel && stopsFrom(entry) <= now && (entry.reason === "bounce" || purpose === "marketing"),
  );
  if (suppression) return { allowed: false, reason: "suppressed", detail: suppression.reason };

  const relevant = state.consents
    .filter(
      (record) =>
        record.channel === channel &&
        record.purpose === purpose &&
        (record.action === "revoke" ? stopsFrom(record) <= now : record.effectiveAt.getTime() <= now && record.recordedAt.getTime() <= now),
    )
    .sort((a, b) => a.sequence - b.sequence);
  let lastRevocation = -1;
  relevant.forEach((record, index) => {
    if (record.action === "revoke") lastRevocation = index;
  });
  const grants = relevant.slice(lastRevocation + 1).filter((record) => record.action === "grant");
  const live = grants.filter((record) => record.expiresAt === null || record.expiresAt.getTime() > now);
  const latestLive = live.at(-1);
  if (latestLive?.basis) return { allowed: true, basis: latestLive.basis };
  if (grants.length > 0) return { allowed: false, reason: "expired" };
  if (lastRevocation >= 0) return { allowed: false, reason: "revoked" };
  return { allowed: false, reason: "no_consent" };
}
