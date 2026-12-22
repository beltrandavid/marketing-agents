import { describe, expect, it } from "vitest";
import { normalizeContactValue, normalizeOrganizationName } from "./provenance";

describe("msf WI-03-T03: matching keys keep distinct records apart", () => {
  it("keeps names in non-Latin scripts distinct and strips only trailing legal forms", () => {
    expect(normalizeOrganizationName("東京ホテル")).toBe("東京ホテル");
    expect(normalizeOrganizationName("東京ホテル")).not.toBe(normalizeOrganizationName("大阪会場"));
    expect(normalizeOrganizationName("Café Solutions, LLC")).toBe("cafe solutions");
    expect(normalizeOrganizationName("Corp Solutions")).toBe("corp solutions");
  });

  it("keeps the case of URL paths and queries, which can be case-sensitive", () => {
    expect(normalizeContactValue("form", "HTTPS://Example.COM/forms/AbC?id=Xy")).toBe("https://example.com/forms/AbC?id=Xy");
    expect(normalizeContactValue("form", "https://example.com/forms/AbC")).not.toBe(
      normalizeContactValue("form", "https://example.com/forms/abc"),
    );
    expect(normalizeContactValue("email", " Pat@Example.com ")).toBe("pat@example.com");
    expect(normalizeContactValue("phone", "+1 (555) 010-0000")).toBe("+15550100000");
  });

  it("gives every spelling of one phone number, email address, or URL the same key", () => {
    const phones = ["+1 (555) 123-4567", "555-123-4567", "1-555-123-4567", "555.123.4567 ext 9"];
    expect(new Set(phones.map((phone) => normalizeContactValue("phone", phone, { region: "US" })))).toEqual(new Set(["+15551234567"]));
    expect(normalizeContactValue("phone", "514-555-0199", { region: "CA" })).toBe("+15145550199");
    // Without a country code or a region the number cannot be read, so it is refused rather than guessed.
    expect(normalizeContactValue("phone", "555-123-4567")).toBeNull();
    expect(normalizeContactValue("phone", "unknown", { region: "US" })).toBeNull();

    expect(normalizeContactValue("email", "Jo <Jo@Example.com>")).toBe("jo@example.com");
    expect(normalizeContactValue("email", "mailto:jo@example.com")).toBe("jo@example.com");
    expect(normalizeContactValue("email", "jo at example dot com")).toBeNull();

    expect(normalizeContactValue("postal", "12 Main St,  Springfield")).toBe(normalizeContactValue("postal", "12 MAIN ST, springfield"));
    expect(normalizeContactValue("social", "http://www.instagram.com/harbor/?igshid=abc")).toBe("https://instagram.com/harbor");
    expect(normalizeContactValue("form", "http://example.com/contact/")).toBe("https://example.com/contact");
  });
});
