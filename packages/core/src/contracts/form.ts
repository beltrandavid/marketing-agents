import { z } from "zod";
import type { FieldError } from "./envelope";
import { entityTypeRegistry } from "../entity-types/registry";
import { contractReferenceFields, contractSchemas, type ContractKind } from "./schemas";

/**
 * Turns a contract schema into simple form fields for the operator console, and form input back
 * into contract data. Each top-level field gets one control; nested objects and lists of objects
 * are edited as JSON. Validation still happens against the schema when the contract is saved.
 */

export type FieldControl =
  | { type: "text" }
  | { type: "number" }
  | { type: "select"; options: string[] }
  | { type: "checkboxes"; options: string[] }
  | { type: "lines" }
  | { type: "json" }
  | { type: "reference"; kind: ContractKind; many: boolean };

export interface FieldDescriptor {
  name: string;
  label: string;
  required: boolean;
  control: FieldControl;
}

function unwrap(schema: z.ZodTypeAny): { inner: z.ZodTypeAny; required: boolean } {
  let inner = schema;
  let required = true;
  for (;;) {
    if (inner instanceof z.ZodOptional) {
      required = false;
      inner = inner.unwrap();
    } else if (inner instanceof z.ZodDefault) {
      required = false;
      inner = inner.removeDefault();
    } else if (inner instanceof z.ZodEffects) {
      inner = inner.innerType();
    } else {
      return { inner, required };
    }
  }
}

export function fieldLabel(name: string): string {
  const usd = name.endsWith("Usd");
  const words = name
    .replace(/Usd$/, "")
    .replace(/Ids?$/, (match) => (match === "Ids" ? "s" : ""))
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase();
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}${usd ? " (USD)" : ""}`;
}

function shapeOf(kind: ContractKind): Record<string, z.ZodTypeAny> {
  return (unwrap(contractSchemas[kind]).inner as z.ZodObject<z.ZodRawShape>).shape;
}

/**
 * Known choices for a list-of-text field, by field name. A field listed here is shown as checkboxes
 * instead of free lines, for example the inherited fields a tenant layer may hide.
 */
export type FieldChoices = Record<string, readonly string[]>;

export function describeContractFields(kind: ContractKind, choices: FieldChoices = {}): FieldDescriptor[] {
  return Object.entries(shapeOf(kind)).map(([name, schema]) => {
    const { inner, required } = unwrap(schema);
    const reference = contractReferenceFields[kind][name];
    let control: FieldControl;
    if (reference) control = { type: "reference", kind: reference.kind, many: reference.many };
    else if (choices[name]) control = { type: "checkboxes", options: [...choices[name]] };
    else if (name === "entityType" || name === "targetEntityType") control = { type: "select", options: entityTypeRegistry.keys() };
    else if (inner instanceof z.ZodString) control = { type: "text" };
    else if (inner instanceof z.ZodNumber) control = { type: "number" };
    else if (inner instanceof z.ZodEnum) control = { type: "select", options: [...inner.options] };
    else if (inner instanceof z.ZodArray) {
      const element = unwrap(inner.element).inner;
      control =
        element instanceof z.ZodEnum
          ? { type: "checkboxes", options: [...element.options] }
          : element instanceof z.ZodString
            ? { type: "lines" }
            : { type: "json" };
    } else control = { type: "json" };
    return { name, label: fieldLabel(name), required, control };
  });
}

export type FormValues = Record<string, string | string[]>;

/** Contract data as form values: strings for inputs, string lists for checkboxes and multi-references. */
export function formValuesFromData(kind: ContractKind, data: Record<string, unknown>, choices: FieldChoices = {}): FormValues {
  const values: FormValues = {};
  for (const field of describeContractFields(kind, choices)) {
    const value = data[field.name];
    if (value === undefined || value === null) continue;
    switch (field.control.type) {
      case "checkboxes":
        values[field.name] = (value as string[]).map(String);
        break;
      case "reference":
        // Lowercase so an imported id in capitals still matches its option (option values are lowercase).
        values[field.name] = field.control.many
          ? (value as string[]).map((id) => String(id).toLowerCase())
          : String(value).toLowerCase();
        break;
      case "lines":
        values[field.name] = (value as string[]).join("\n");
        break;
      case "json":
        values[field.name] = JSON.stringify(value, null, 2);
        break;
      default:
        values[field.name] = String(value);
    }
  }
  return values;
}

/** Read submitted form values into contract data, reporting fields that cannot be read (bad JSON, not a number). */
export function dataFromFormValues(kind: ContractKind, values: FormValues): { data: Record<string, unknown>; errors: FieldError[] } {
  const data: Record<string, unknown> = {};
  const errors: FieldError[] = [];
  const single = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
  const list = (value: string | string[] | undefined) => (Array.isArray(value) ? value : value ? [value] : []).filter(Boolean);
  for (const field of describeContractFields(kind)) {
    const raw = values[field.name];
    switch (field.control.type) {
      case "checkboxes":
        if (list(raw).length) data[field.name] = list(raw);
        break;
      case "reference":
        if (field.control.many) data[field.name] = list(raw);
        else if (single(raw)) data[field.name] = single(raw);
        break;
      case "lines": {
        // One textarea, or one value per checkbox when the form offered known choices.
        const lines = list(raw)
          .flatMap((value) => value.split("\n"))
          .map((line) => line.trim())
          .filter(Boolean);
        if (lines.length) data[field.name] = lines;
        break;
      }
      case "number": {
        const text = single(raw);
        if (!text) break;
        const number = Number(text);
        if (Number.isFinite(number)) data[field.name] = number;
        else errors.push({ path: field.name, message: "Enter a number" });
        break;
      }
      case "json": {
        const text = single(raw);
        if (!text) break;
        try {
          data[field.name] = JSON.parse(text);
        } catch {
          errors.push({ path: field.name, message: "Not valid JSON" });
        }
        break;
      }
      default:
        if (single(raw)) data[field.name] = single(raw);
    }
  }
  return { data, errors };
}
