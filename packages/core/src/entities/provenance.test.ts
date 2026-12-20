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
});
