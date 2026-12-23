import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { audienceSpecSchema } from "../contracts/schemas";
import { entitySchemaSchema, industryLayerSchema } from "./layer";
import { entityTypeRegistry, industryLayers } from "./registry";
import { attributesSchema, checkAttributes, EntityTypeRegistry, LayerError, missingAttributes, missingRoles, normalizeTitle, resolveTenantType } from "./resolve";

const business = {
  key: "weddings.business",
  version: 1,
  entity: "organization",
  label: "Wedding business",
  fields: [
    { key: "serviceArea", type: "text", label: "Service area" },
    { key: "priceTier", type: "enum", label: "Price tier", values: ["budget", "mid", "premium", "luxury"] },
  ],
  roles: [{ name: "Owner", titles: ["Founder"], function: "executive", seniority: "owner", decisionRole: "decision_maker" }],
};
const venue = {
  key: "weddings.venue",
  version: 1,
  parent: "weddings.business@1",
  entity: "organization",
  label: "Wedding venue",
  fields: [
    { key: "guestCapacity", type: "number", label: "Guest capacity" },
    { key: "venueStyle", type: "enum_list", label: "Venue style", values: ["barn", "ballroom", "garden", "vineyard"] },
  ],
  roles: [{ name: "Venue Manager", titles: ["Venue Director"], function: "operations", seniority: "manager", decisionRole: "decision_maker" }],
};
const retailer = {
  key: "automotive.retailer",
  version: 1,
  entity: "organization",
  label: "Vehicle retailer",
  roles: [
    { name: "Dealer Principal", titles: ["Dealer Operator"], function: "executive", seniority: "owner", decisionRole: "decision_maker" },
    { name: "General Sales Manager", titles: ["GSM"], function: "sales", seniority: "director", decisionRole: "decision_maker" },
    { name: "Sales Manager", titles: [], function: "sales", seniority: "manager", decisionRole: "influencer" },
  ],
};

const errorsOf = (build: () => unknown) => {
  try {
    build();
  } catch (error) {
    if (error instanceof LayerError) return error.fieldErrors;
    throw error;
  }
  throw new Error("Expected a LayerError");
};

describe("msf WI-23-T01: layers resolve in order with tenant changes applied", () => {
  const registry = new EntityTypeRegistry([venue, business]);
  const tenantLayer = entitySchemaSchema.parse({
    name: "Venues we work with",
    entityType: "weddings.venue",
    industryVersion: 1,
    addFields: [{ key: "allowsOutsidePhotographers", type: "boolean", label: "Allows outside photographers", required: true }],
    hideFields: ["serviceArea"],
    valueChanges: [{ field: "priceTier", remove: ["budget", "mid"] }],
  });

  it("keeps what an ancestor requires of a field when a child layer repeats the field", () => {
    const parent = industryLayerSchema.parse({
      key: "trades.business",
      version: 1,
      entity: "organization",
      label: "Trade business",
      fields: [{ key: "licenseNumber", type: "text", label: "License number", required: true, evidenceRequired: true }],
    });
    const child = industryLayerSchema.parse({
      key: "trades.electrician",
      version: 1,
      parent: "trades.business@1",
      entity: "organization",
      label: "Electrician",
      fields: [{ key: "licenseNumber", type: "text", label: "Electrical license number" }],
    });
    const field = new EntityTypeRegistry([parent, child]).resolve("trades.electrician", 1).fields.find((candidate) => candidate.key === "licenseNumber");
    expect(field).toMatchObject({ label: "Electrical license number", required: true, evidenceRequired: true, definedBy: "trades.business@1" });
  });

  it("counts a required field as missing even when every object inherits something of that name", () => {
    const type = resolveTenantType(
      registry,
      entitySchemaSchema.parse({
        name: "Venues",
        entityType: "weddings.venue",
        industryVersion: 1,
        addFields: [{ key: "toString", type: "text", label: "Display form", required: true }],
      }),
    );
    expect(missingAttributes(type, {})).toEqual([{ path: "attributes.toString", message: "weddings.venue needs this field" }]);
    expect(missingAttributes(type, { toString: "Harbor Venue" })).toEqual([]);
  });

  it("puts ancestor fields first, then the type's own, then the tenant's, with hidden and narrowed fields applied", () => {
    const type = resolveTenantType(registry, tenantLayer);
    expect(type.lineage).toEqual(["weddings.business@1", "weddings.venue@1"]);
    expect(type.fields.map((field) => [field.key, field.definedBy])).toEqual([
      ["priceTier", "weddings.business@1"],
      ["guestCapacity", "weddings.venue@1"],
      ["venueStyle", "weddings.venue@1"],
      ["allowsOutsidePhotographers", "tenant"],
    ]);
    expect(type.fields.find((field) => field.key === "priceTier")!.values).toEqual(["premium", "luxury"]);
    expect(type.roles.map((role) => role.name)).toEqual(["Owner", "Venue Manager"]);
  });

  it("resolves to the same schema every time", () => {
    expect(resolveTenantType(registry, tenantLayer)).toEqual(resolveTenantType(registry, tenantLayer));
    expect(new EntityTypeRegistry([business, venue]).resolve("weddings.venue", 1)).toEqual(registry.resolve("weddings.venue", 1));
  });

  it("turns the resolved type into a schema that checks values and refuses unknown keys", () => {
    const schema = attributesSchema(resolveTenantType(registry, tenantLayer));
    expect(schema.safeParse({ allowsOutsidePhotographers: true, guestCapacity: 180, venueStyle: ["barn"], priceTier: "luxury" }).success).toBe(true);
    expect(schema.safeParse({ guestCapacity: 180 }).success).toBe(false);
    expect(schema.safeParse({ allowsOutsidePhotographers: true, priceTier: "budget" }).success).toBe(false);
    expect(schema.safeParse({ allowsOutsidePhotographers: true, serviceArea: "Orange County" }).success).toBe(false);
    expect(checkAttributes(resolveTenantType(registry, tenantLayer), { guestCapacity: "180", parking: true }).errors).toEqual([
      { path: "attributes.guestCapacity", message: expect.any(String) },
      { path: "attributes.parking", message: "weddings.venue has no field parking" },
    ]);
  });

  it("loads every published layer file, and lists each one in the registry", () => {
    const directory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../entity-types");
    const files = readdirSync(directory).filter((file) => file.endsWith(".json")).sort();
    const listed = industryLayers.map((layer) => `${layer.key}@${layer.version}.json`).sort();
    expect(listed).toEqual(files);
    for (const file of files) {
      const layer = industryLayerSchema.parse(JSON.parse(readFileSync(path.join(directory, file), "utf8")));
      expect(`${layer.key}@${layer.version}.json`).toBe(file);
    }
    expect(entityTypeRegistry.keys()).toEqual(expect.arrayContaining(["automotive.dealer_group", "business_services.company", "weddings.venue"]));
  });
});

describe("msf WI-23-T02: invalid layers are rejected", () => {
  it("rejects a child that changes an inherited field's type", () => {
    const child = { ...venue, fields: [{ key: "serviceArea", type: "number", label: "Service area" }] };
    expect(errorsOf(() => new EntityTypeRegistry([business, child]))).toEqual([
      { path: "weddings.venue@1.fields.0.key", message: expect.stringMatching(/cannot change its type to number/) },
    ]);
  });

  it("rejects a layer that redefines a base field", () => {
    const layer = { ...business, fields: [{ key: "domain", type: "text", label: "Domain" }] };
    expect(errorsOf(() => new EntityTypeRegistry([layer]))).toEqual([
      { path: "weddings.business@1.fields.0.key", message: "domain is a base field and cannot be redefined" },
    ]);
  });

  it("rejects an inheritance cycle, a missing parent, and a parent of another entity", () => {
    const a = { ...business, parent: "weddings.venue@1" };
    expect(errorsOf(() => new EntityTypeRegistry([a, venue]))[0]!.message).toMatch(/^Inheritance cycle: /);
    expect(errorsOf(() => new EntityTypeRegistry([venue]))[0]!.message).toBe("There is no layer weddings.business@1");
    const person = { key: "weddings.contact", version: 1, parent: "weddings.business@1", entity: "person", label: "Contact" };
    expect(errorsOf(() => new EntityTypeRegistry([business, person]))[0]!.message).toMatch(/describes a organization, not a person/);
  });

  it("rejects a version published twice and a malformed file, naming the layer", () => {
    expect(errorsOf(() => new EntityTypeRegistry([business, business]))).toEqual([
      { path: "weddings.business@1", message: "This layer version is defined twice" },
    ]);
    const malformed = { ...business, fields: [{ key: "price_tier", type: "enum", label: "Price tier" }] };
    expect(errorsOf(() => new EntityTypeRegistry([malformed])).map((error) => error.path)).toEqual([
      "weddings.business.fields.0.key",
      "weddings.business.fields.0.values",
    ]);
  });

  it("rejects a tenant layer that changes a type, re-adds or hides a field that is not there, or empties a value list", () => {
    const registry = new EntityTypeRegistry([business, venue]);
    const tenant = (changes: Record<string, unknown>) =>
      errorsOf(() => resolveTenantType(registry, entitySchemaSchema.parse({ name: "Venues", entityType: "weddings.venue", industryVersion: 1, ...changes })));
    expect(tenant({ addFields: [{ key: "guestCapacity", type: "text", label: "Capacity" }] })[0]!.message).toMatch(/a tenant layer cannot change its type/);
    expect(tenant({ addFields: [{ key: "name", type: "text", label: "Name" }] })[0]!.message).toBe("name is a base field and cannot be redefined");
    expect(tenant({ hideFields: ["parking"] })).toEqual([{ path: "hideFields.0", message: "There is no inherited field parking to hide" }]);
    expect(tenant({ requireFields: ["serviceArea"], hideFields: ["serviceArea"] })[0]!.path).toBe("requireFields.0");
    expect(tenant({ valueChanges: [{ field: "priceTier", remove: ["budget", "mid", "premium", "luxury"] }] })[0]!.message).toBe("priceTier would allow no value");
    expect(tenant({ industryVersion: 2 })).toEqual([{ path: "industryVersion", message: "There is no entity type weddings.venue@2" }]);
  });
});

describe("msf WI-21-T02: entity-type role taxonomies map titles without shared industry code", () => {
  const registry = new EntityTypeRegistry([business, venue, retailer]);
  const dealer = registry.resolve("automotive.retailer", 1);
  const weddingVenue = registry.resolve("weddings.venue", 1);

  it("maps a title by its own type's taxonomy only", () => {
    expect(normalizeTitle(dealer, "General Sales Manager")).toEqual({ role: "General Sales Manager", function: "sales", seniority: "director", decisionRole: "decision_maker" });
    expect(normalizeTitle(dealer, " dealer  principal ")).toMatchObject({ role: "Dealer Principal", seniority: "owner" });
    expect(normalizeTitle(dealer, "G.S.M.")).toMatchObject({ role: null });
    expect(normalizeTitle(dealer, "gsm")).toMatchObject({ role: "General Sales Manager" });
    expect(normalizeTitle(weddingVenue, "General Sales Manager")).toEqual({ role: null, function: "unknown", seniority: "unknown", decisionRole: "unknown" });
    expect(normalizeTitle(weddingVenue, "Venue Director")).toMatchObject({ role: "Venue Manager", function: "operations" });
    expect(normalizeTitle(dealer, "Venue Director")).toMatchObject({ role: null, decisionRole: "unknown" });
  });

  it("guesses nothing from a title's words, and maps nothing without a type", () => {
    expect(normalizeTitle(dealer, "Assistant Sales Manager")).toMatchObject({ role: null, function: "unknown" });
    expect(normalizeTitle(null, "Dealer Principal")).toMatchObject({ role: null });
    expect(normalizeTitle(dealer, "—")).toMatchObject({ role: null });
  });

  it("rejects a role mapped to an unknown value, and a title that means two roles", () => {
    const wrong = { ...retailer, roles: [{ name: "Dealer Principal", function: "executive", seniority: "boss", decisionRole: "decision_maker" }] };
    expect(errorsOf(() => new EntityTypeRegistry([wrong]))[0]!.path).toBe("automotive.retailer.roles.0.seniority");
    const twice = { ...retailer, roles: [...retailer.roles, { name: "Sales Director", titles: ["GSM"], function: "sales", seniority: "director", decisionRole: "influencer" }] };
    expect(errorsOf(() => new EntityTypeRegistry([twice]))[0]!.message).toBe('The title "gsm" maps to both General Sales Manager and Sales Director');
  });

  it("finds the roles an audience selects that its target type does not define", () => {
    const audience = audienceSpecSchema.parse({
      name: "Dealer sales leaders",
      kind: "organization",
      businessProfileId: "11111111-1111-4111-8111-111111111111",
      geography: { regions: ["US"] },
      allowedChannels: ["email"],
      volume: { targetCount: 50 },
      targetEntityType: "automotive.retailer",
      roles: ["general sales manager", "Internet Sales Manager"],
    });
    expect(missingRoles(dealer, audience.roles)).toEqual(["Internet Sales Manager"]);
    expect(missingRoles(weddingVenue, audience.roles)).toEqual(audience.roles);
  });
});
