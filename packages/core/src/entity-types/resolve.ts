import { z } from "zod";
import type { FieldError } from "../contracts/envelope";
import {
  baseFields,
  industryLayerSchema,
  type AttributeField,
  type DecisionRole,
  type EntityKind,
  type EntitySchema,
  type IndustryLayer,
  type JobFunction,
  type RoleDefinition,
  type Seniority,
} from "./layer";

/** A layer, or a set of layers, is not usable. `fieldErrors` address the offending part. */
export class LayerError extends Error {
  constructor(readonly fieldErrors: FieldError[]) {
    super(`Entity type layer is invalid: ${fieldErrors.map((error) => `${error.path || "(root)"}: ${error.message}`).join("; ")}`);
    this.name = "LayerError";
  }
}

export interface ResolvedField extends AttributeField {
  /** The layer that first defined the field: a pin such as `weddings.business@1`, or `tenant`. */
  definedBy: string;
}

export interface ResolvedEntityType {
  key: string;
  version: number;
  entity: EntityKind;
  label: string;
  /** Layer pins from the root ancestor down to the pinned type. */
  lineage: string[];
  fields: ResolvedField[];
  roles: RoleDefinition[];
  fitCriteria: IndustryLayer["fitCriteria"];
}

const pinOf = (layer: Pick<IndustryLayer, "key" | "version">) => `${layer.key}@${layer.version}`;

/** Every published version of every industry layer. Building one validates the whole set, so a broken layer fails at load. */
export class EntityTypeRegistry {
  private readonly layers = new Map<string, IndustryLayer>();
  private readonly resolved = new Map<string, ResolvedEntityType>();

  constructor(sources: readonly unknown[]) {
    const errors: FieldError[] = [];
    for (const [index, source] of sources.entries()) {
      const parsed = industryLayerSchema.safeParse(source);
      if (!parsed.success) {
        const key = (source as { key?: unknown } | null)?.key;
        errors.push(
          ...parsed.error.issues.map((issue) => ({
            path: [typeof key === "string" ? key : String(index), ...issue.path.map(String)].join("."),
            message: issue.message,
          })),
        );
        continue;
      }
      const pin = pinOf(parsed.data);
      if (this.layers.has(pin)) errors.push({ path: pin, message: "This layer version is defined twice" });
      this.layers.set(pin, parsed.data);
    }
    if (errors.length > 0) throw new LayerError(errors);
    for (const layer of this.layers.values()) this.resolve(layer.key, layer.version);
  }

  /** Entity type keys, sorted. */
  keys(): string[] {
    return [...new Set([...this.layers.values()].map((layer) => layer.key))].sort();
  }

  /** Published versions of one key, oldest first. */
  versions(key: string): number[] {
    return [...this.layers.values()]
      .filter((layer) => layer.key === key)
      .map((layer) => layer.version)
      .sort((a, b) => a - b);
  }

  /** The industry type at one version: every ancestor's fields and roles, root first. */
  resolve(key: string, version: number): ResolvedEntityType {
    const pin = `${key}@${version}`;
    const cached = this.resolved.get(pin);
    if (cached) return cached;
    const chain = this.ancestry(pin);
    const leaf = chain.at(-1)!;
    const fields = new Map<string, ResolvedField>();
    const roles = new Map<string, RoleDefinition>();
    const fitCriteria = new Map<string, IndustryLayer["fitCriteria"][number]>();
    for (const layer of chain) {
      const from = pinOf(layer);
      if (layer.entity !== leaf.entity) {
        throw new LayerError([{ path: `${pin}.parent`, message: `${from} describes a ${layer.entity}, not a ${leaf.entity}` }]);
      }
      addFields(fields, layer.fields, layer.entity, from, `${from}.fields`);
      for (const role of layer.roles) roles.set(roleKey(role.name), role);
      for (const criterion of layer.fitCriteria) fitCriteria.set(criterion.criterion, criterion);
    }
    assertTitlesUnambiguous([...roles.values()], pin);
    const type: ResolvedEntityType = {
      key: leaf.key,
      version: leaf.version,
      entity: leaf.entity,
      label: leaf.label,
      lineage: chain.map(pinOf),
      fields: [...fields.values()],
      roles: [...roles.values()],
      fitCriteria: [...fitCriteria.values()],
    };
    this.resolved.set(pin, type);
    return type;
  }

  private ancestry(pin: string): IndustryLayer[] {
    const chain: IndustryLayer[] = [];
    const seen = new Set<string>();
    for (let next: string | undefined = pin; next; next = chain[0]!.parent) {
      if (seen.has(next)) {
        throw new LayerError([{ path: `${pin}.parent`, message: `Inheritance cycle: ${[...seen, next].join(" -> ")}` }]);
      }
      seen.add(next);
      const layer = this.layers.get(next);
      if (!layer) {
        throw new LayerError([
          next === pin
            ? { path: "industryVersion", message: `There is no entity type ${pin}` }
            : { path: `${pin}.parent`, message: `There is no layer ${next}` },
        ]);
      }
      chain.unshift(layer);
    }
    return chain;
  }
}

function addFields(
  into: Map<string, ResolvedField>,
  fields: readonly AttributeField[],
  entity: EntityKind,
  definedBy: string,
  path: string,
): void {
  const here = new Set<string>();
  for (const [index, field] of fields.entries()) {
    const at = `${path}.${index}.key`;
    if (baseFields[entity].includes(field.key)) {
      throw new LayerError([{ path: at, message: `${field.key} is a base field and cannot be redefined` }]);
    }
    if (here.has(field.key)) throw new LayerError([{ path: at, message: `${field.key} is defined twice in this layer` }]);
    here.add(field.key);
    const inherited = into.get(field.key);
    if (inherited && inherited.type !== field.type) {
      throw new LayerError([
        { path: at, message: `${field.key} is a ${inherited.type} field in ${inherited.definedBy}; a layer cannot change its type to ${field.type}` },
      ]);
    }
    // A layer that repeats an inherited field may relabel it or require more, never less: what an ancestor
    // requires stays required.
    into.set(field.key, {
      ...field,
      required: field.required || (inherited?.required ?? false),
      evidenceRequired: field.evidenceRequired || (inherited?.evidenceRequired ?? false),
      definedBy: inherited?.definedBy ?? definedBy,
    });
  }
}

/** Apply a tenant layer to its pinned industry type. Order: add fields, change values, require, hide. */
export function resolveTenantType(registry: EntityTypeRegistry, tenant: EntitySchema): ResolvedEntityType {
  const industry = registry.resolve(tenant.entityType, tenant.industryVersion);
  const errors: FieldError[] = [];
  const fields = new Map(industry.fields.map((field) => [field.key, field]));
  for (const [index, field] of tenant.addFields.entries()) {
    const existing = industry.fields.find((candidate) => candidate.key === field.key);
    if (existing) {
      errors.push({
        path: `addFields.${index}.key`,
        message:
          existing.type === field.type
            ? `${field.key} already comes from ${existing.definedBy}; change its values or require it instead`
            : `${field.key} is a ${existing.type} field in ${existing.definedBy}; a tenant layer cannot change its type`,
      });
    }
  }
  if (errors.length > 0) throw new LayerError(errors);
  addFields(fields, tenant.addFields, industry.entity, "tenant", "addFields");

  for (const [index, change] of tenant.valueChanges.entries()) {
    const field = fields.get(change.field);
    if (!field?.values) {
      errors.push({ path: `valueChanges.${index}.field`, message: `${change.field} is not an inherited field with allowed values` });
      continue;
    }
    const absent = change.remove.filter((value) => !field.values!.includes(value));
    if (absent.length > 0) {
      errors.push({ path: `valueChanges.${index}.remove`, message: `Not allowed values of ${change.field}: ${absent.join(", ")}` });
    }
    const values = [...new Set([...field.values.filter((value) => !change.remove.includes(value)), ...change.add])];
    if (values.length === 0) errors.push({ path: `valueChanges.${index}.remove`, message: `${change.field} would allow no value` });
    fields.set(change.field, { ...field, values });
  }
  for (const [index, key] of tenant.requireFields.entries()) {
    const field = fields.get(key);
    if (!field) errors.push({ path: `requireFields.${index}`, message: `There is no field ${key} to require` });
    else if (tenant.hideFields.includes(key)) errors.push({ path: `requireFields.${index}`, message: `${key} is hidden, so it cannot be required` });
    else fields.set(key, { ...field, required: true });
  }
  for (const [index, key] of tenant.hideFields.entries()) {
    if (!industry.fields.some((field) => field.key === key)) {
      errors.push({ path: `hideFields.${index}`, message: `There is no inherited field ${key} to hide` });
    }
    fields.delete(key);
  }
  if (errors.length > 0) throw new LayerError(errors);
  return { ...industry, fields: [...fields.values()] };
}

function valueSchema(field: AttributeField): z.ZodTypeAny {
  const oneOf = () => z.enum(field.values as [string, ...string[]]);
  switch (field.type) {
    case "text":
      return z.string().trim().min(1);
    case "number":
      return z.number().finite();
    case "boolean":
      return z.boolean();
    case "date":
      return z.string().date("Use a date such as 2027-05-31");
    case "url":
      return z
        .string()
        .url()
        .refine((value) => /^https?:\/\//i.test(value), "Use an http or https address");
    case "enum":
      return oneOf();
    case "text_list":
      return z.array(z.string().trim().min(1)).min(1);
    case "enum_list":
      return z.array(oneOf()).min(1);
  }
}

/** The zod schema for an entity's whole `attributes` object. Unknown keys are refused. */
export function attributesSchema(type: ResolvedEntityType): z.ZodType<Record<string, unknown>> {
  const shape = Object.fromEntries(
    type.fields.map((field) => [field.key, field.required ? valueSchema(field) : valueSchema(field).optional()]),
  );
  return z.object(shape).strict() as unknown as z.ZodType<Record<string, unknown>>;
}

/**
 * Check only the attributes one write sets, leaving out whether required ones are still missing, so a
 * record that predates a newly required field can still be improved one field at a time.
 */
export function checkAttributes(
  type: ResolvedEntityType,
  written: Record<string, unknown>,
): { values: Record<string, unknown>; errors: FieldError[] } {
  const values: Record<string, unknown> = {};
  const errors: FieldError[] = [];
  for (const [key, value] of Object.entries(written)) {
    const field = type.fields.find((candidate) => candidate.key === key);
    if (!field) {
      errors.push({ path: `attributes.${key}`, message: `${type.key} has no field ${key}` });
      continue;
    }
    const parsed = valueSchema(field).safeParse(value);
    if (parsed.success) values[key] = parsed.data;
    else errors.push(...parsed.error.issues.map((issue) => ({ path: ["attributes", key, ...issue.path.map(String)].join("."), message: issue.message })));
  }
  return { values, errors };
}

/** Required fields that an attributes object does not have. */
export function missingAttributes(type: ResolvedEntityType, attributes: Record<string, unknown>): FieldError[] {
  return type.fields
    // Own properties only, so a field named like something every object inherits (`toString`) still counts as missing.
    .filter((field) => field.required && (!Object.hasOwn(attributes, field.key) || attributes[field.key] === undefined))
    .map((field) => ({ path: `attributes.${field.key}`, message: `${type.key} needs this field` }));
}

/** Every reason a stored record does not fit a type: unknown, invalid, and missing fields. */
export function attributeErrors(type: ResolvedEntityType, attributes: Record<string, unknown>): FieldError[] {
  return [...checkAttributes(type, attributes).errors, ...missingAttributes(type, attributes)];
}

// ---------------------------------------------------------------- roles

/** A title or role name as a matching key: lowercase, without accents or punctuation. */
export function roleKey(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function assertTitlesUnambiguous(roles: RoleDefinition[], pin: string): void {
  const owners = new Map<string, string>();
  for (const role of roles) {
    for (const key of new Set([role.name, ...role.titles].map(roleKey))) {
      const owner = owners.get(key);
      if (owner) throw new LayerError([{ path: `${pin}.roles`, message: `The title "${key}" maps to both ${owner} and ${role.name}` }]);
      owners.set(key, role.name);
    }
  }
}

export interface NormalizedRole {
  /** The taxonomy role, or null when the title matches none. */
  role: string | null;
  function: JobFunction;
  seniority: Seniority;
  decisionRole: DecisionRole;
}

/** Map a title through one type's taxonomy. A title that matches no role stays unknown; nothing is inferred from its words. */
export function normalizeTitle(type: Pick<ResolvedEntityType, "roles"> | null, title: string): NormalizedRole {
  const key = roleKey(title);
  const role = key ? type?.roles.find((candidate) => [candidate.name, ...candidate.titles].some((name) => roleKey(name) === key)) : undefined;
  if (!role) return { role: null, function: "unknown", seniority: "unknown", decisionRole: "unknown" };
  return { role: role.name, function: role.function, seniority: role.seniority, decisionRole: role.decisionRole };
}

/** Roles in `selected` that the type's taxonomy does not define. */
export function missingRoles(type: Pick<ResolvedEntityType, "roles">, selected: readonly string[]): string[] {
  const names = new Set(type.roles.map((role) => roleKey(role.name)));
  return selected.filter((name) => !names.has(roleKey(name)));
}
