import { describe, expect, it } from "vitest";
import { exportContract, importContract, ContractValidationError } from "./envelope";
import { dataFromFormValues, describeContractFields, formValuesFromData } from "./form";

const id = "6f1d2c1e-8a4b-4c2d-9e3f-0a1b2c3d4e5f";
const profileId = "7a1d2c1e-8a4b-4c2d-9e3f-0a1b2c3d4e5f";

const spec = {
  name: "Startups that need marketing",
  kind: "organization",
  businessProfileId: profileId,
  firmographics: { industries: ["SaaS"], employeeRange: { min: 5, max: 50 }, keywords: [] },
  geography: { regions: ["US"] },
  allowedChannels: ["email"],
  volume: { targetCount: 100 },
};

describe("contract envelopes and forms", () => {
  it("exports canonical JSON that imports and re-exports byte for byte", () => {
    const exported = exportContract({ kind: "audience_spec", id, version: 3, schemaVersion: 1, data: spec });
    const imported = importContract(exported);
    expect(exportContract(imported)).toBe(exported);
    expect(exported.indexOf('"data"')).toBeLessThan(exported.indexOf('"id"'));
  });

  it("rejects an export with unknown fields or bad data", () => {
    const exported = JSON.parse(exportContract({ kind: "audience_spec", id, version: 1, schemaVersion: 1, data: spec }));
    expect(() => importContract(JSON.stringify({ ...exported, extra: true }))).toThrow(ContractValidationError);
    expect(() => importContract(JSON.stringify({ ...exported, data: { ...spec, kind: "planet" } }))).toThrow(ContractValidationError);
    expect(() => importContract("not json")).toThrow(ContractValidationError);
  });

  it("round-trips contract data through form values", () => {
    const fields = describeContractFields("audience_spec");
    expect(fields.find((field) => field.name === "offerIds")).toMatchObject({ label: "Offers", control: { type: "reference", kind: "offer", many: true } });
    expect(fields.find((field) => field.name === "allowedChannels")?.control.type).toBe("checkboxes");
    expect(fields.find((field) => field.name === "firmographics")?.control.type).toBe("json");
    const values = formValuesFromData("audience_spec", spec);
    const { data, errors } = dataFromFormValues("audience_spec", values);
    expect(errors).toEqual([]);
    expect(data).toEqual({ ...spec, offerIds: [] });
  });

  it("reports unreadable JSON and numbers against their fields", () => {
    const { errors } = dataFromFormValues("business_profile", { name: "X", averageOrderValueUsd: "lots", conversionDefinitions: "[{" });
    expect(errors).toEqual([
      { path: "averageOrderValueUsd", message: "Enter a number" },
      { path: "conversionDefinitions", message: "Not valid JSON" },
    ]);
  });
});
