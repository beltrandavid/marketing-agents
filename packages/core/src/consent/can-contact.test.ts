import { describe, expect, it } from "vitest";
import { canContact, consentRecordInputSchema, type ConsentRecordView, type ConsentState } from "./can-contact";

const at = new Date("2026-12-20T12:00:00Z");
const days = (n: number) => new Date(at.getTime() + n * 86_400_000);

const grant = (overrides: Partial<ConsentRecordView>): ConsentRecordView => ({
  action: "grant",
  basis: "express_consent",
  purpose: "marketing",
  channel: "email",
  effectiveAt: days(-30),
  expiresAt: null,
  recordedAt: days(-30),
  sequence: 1,
  ...overrides,
});

const state = (consents: ConsentRecordView[], overrides: Partial<ConsentState> = {}): ConsentState => ({
  contactPoint: { channel: "email", permittedUses: ["marketing", "service"] },
  consents,
  suppressions: [],
  ...overrides,
});

describe("msf WI-04-T01: canContact honors basis, expiry, revocation, and suppression", () => {
  it("allows each valid, unexpired basis", () => {
    for (const basis of ["express_consent", "legitimate_interest"] as const) {
      expect(canContact(state([grant({ basis })]), "email", "marketing", at)).toEqual({ allowed: true, basis });
    }
    for (const basis of ["implied_existing_relationship", "implied_conspicuous_publication"] as const) {
      expect(canContact(state([grant({ basis, expiresAt: days(30) })]), "email", "marketing", at)).toEqual({ allowed: true, basis });
    }
  });

  it("orders records with identical times by ledger sequence, so a later revocation wins", () => {
    const tiedGrant = grant({ effectiveAt: days(-1), recordedAt: days(-1), sequence: 7 });
    const tiedRevoke = { ...tiedGrant, action: "revoke" as const, basis: null, sequence: 8 };
    expect(canContact(state([tiedRevoke, tiedGrant]), "email", "marketing", at)).toEqual({ allowed: false, reason: "revoked" });
    expect(canContact(state([{ ...tiedRevoke, sequence: 6 }, tiedGrant]), "email", "marketing", at).allowed).toBe(true);
  });

  it("lets a revocation recorded later win, even when it is backdated before the grant", () => {
    const grantDay2 = grant({ effectiveAt: days(-2), recordedAt: days(-2), sequence: 1 });
    // The person asked on day -3; we processed the opt-out on day -1.
    const lateRevoke = { ...grant({}), action: "revoke" as const, basis: null, effectiveAt: days(-3), recordedAt: days(-1), sequence: 2 };
    expect(canContact(state([grantDay2, lateRevoke]), "email", "marketing", at)).toEqual({ allowed: false, reason: "revoked" });
    // A grant only counts if we recorded it after the last revocation, whatever date it claims.
    const backdatedGrant = grant({ effectiveAt: days(-20), recordedAt: days(-1), sequence: 0 });
    expect(canContact(state([lateRevoke, backdatedGrant]), "email", "marketing", at)).toEqual({ allowed: false, reason: "revoked" });
  });

  it("blocks from the time a stop was recorded, even if its effective time is in the future", () => {
    const futureRevoke = { ...grant({}), action: "revoke" as const, basis: null, effectiveAt: days(1), recordedAt: days(-1), sequence: 2 };
    expect(canContact(state([grant({}), futureRevoke]), "email", "marketing", at)).toEqual({ allowed: false, reason: "revoked" });
    const futureOptOut = { channel: "email" as const, reason: "opt_out" as const, effectiveAt: new Date(at.getTime() + 3_600_000), recordedAt: at };
    expect(canContact(state([grant({})], { suppressions: [futureOptOut] }), "email", "marketing", at)).toMatchObject({
      allowed: false,
      reason: "suppressed",
    });
    // A stop recorded after the decision time does not reach back before it was recorded or stated.
    const laterOptOut = { ...futureOptOut, recordedAt: days(1) };
    expect(canContact(state([grant({})], { suppressions: [laterOptOut] }), "email", "marketing", at).allowed).toBe(true);
  });

  it("refuses an expired implied consent", () => {
    const expired = grant({ basis: "implied_existing_relationship", expiresAt: days(-1) });
    expect(canContact(state([expired]), "email", "marketing", at)).toEqual({ allowed: false, reason: "expired" });
  });

  it("refuses after a revocation, and allows again only after a later grant", () => {
    const revoked = { ...grant({}), action: "revoke" as const, basis: null, effectiveAt: days(-10), recordedAt: days(-10), sequence: 2 };
    expect(canContact(state([grant({}), revoked]), "email", "marketing", at)).toEqual({ allowed: false, reason: "revoked" });
    const regranted = grant({ effectiveAt: days(-2), recordedAt: days(-2), sequence: 3 });
    expect(canContact(state([grant({}), revoked, regranted]), "email", "marketing", at).allowed).toBe(true);
  });

  it("refuses a bounced address for every purpose and an opted-out one for marketing", () => {
    const bounce = { channel: "email" as const, reason: "bounce" as const, effectiveAt: days(-1), recordedAt: days(-1) };
    expect(canContact(state([grant({})], { suppressions: [bounce] }), "email", "marketing", at)).toEqual({
      allowed: false,
      reason: "suppressed",
      detail: "bounce",
    });
    const inquiry = grant({ purpose: "service", basis: "inquiry", expiresAt: days(30) });
    expect(canContact(state([inquiry], { suppressions: [bounce] }), "email", "service", at).allowed).toBe(false);

    for (const reason of ["opt_out", "complaint", "existing_customer"] as const) {
      const suppression = { channel: "email" as const, reason, effectiveAt: days(-1), recordedAt: days(-1) };
      expect(canContact(state([grant({})], { suppressions: [suppression] }), "email", "marketing", at)).toMatchObject({
        allowed: false,
        reason: "suppressed",
      });
      // An opt-out stops marketing, not a reply to the contact's own inquiry.
      expect(canContact(state([inquiry], { suppressions: [suppression] }), "email", "service", at).allowed).toBe(true);
    }
  });

  it("refuses with no consent, a purpose the route does not permit, a future grant, or another channel", () => {
    expect(canContact(state([]), "email", "marketing", at)).toEqual({ allowed: false, reason: "no_consent" });
    expect(
      canContact(state([grant({})], { contactPoint: { channel: "email", permittedUses: ["service"] } }), "email", "marketing", at),
    ).toEqual({ allowed: false, reason: "use_not_permitted" });
    expect(canContact(state([grant({ effectiveAt: days(1) })]), "email", "marketing", at).allowed).toBe(false);
    expect(canContact(state([grant({})]), "phone", "marketing", at)).toEqual({ allowed: false, reason: "channel_mismatch" });
    expect(canContact(state([grant({ purpose: "service" })]), "email", "marketing", at).allowed).toBe(false);
  });

  it("requires a basis on grants and an expiry on implied bases", () => {
    const base = { purpose: "marketing", channel: "email", jurisdiction: "US-CA", evidence: { url: "https://x.example" }, effectiveAt: at };
    expect(consentRecordInputSchema.safeParse({ ...base, action: "grant" }).success).toBe(false);
    expect(consentRecordInputSchema.safeParse({ ...base, action: "grant", basis: "implied_existing_relationship" }).success).toBe(false);
    expect(consentRecordInputSchema.safeParse({ ...base, action: "grant", basis: "express_consent" }).success).toBe(true);
    expect(consentRecordInputSchema.safeParse({ ...base, action: "revoke", basis: "express_consent" }).success).toBe(false);
    expect(consentRecordInputSchema.safeParse({ ...base, action: "grant", basis: "express_consent", evidence: {} }).success).toBe(false);
  });
});
