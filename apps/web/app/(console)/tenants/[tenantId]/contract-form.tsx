"use client";

import type { ContractKind, FieldDescriptor, FormValues } from "@marketing-agents/core";
import { useActionState } from "react";
import { FieldErrors, hasFieldError } from "../../field-errors";
import { saveContractAction, type ContractFormState } from "./actions";

export interface ReferenceOption {
  id: string;
  label: string;
}

interface Props {
  tenantId: string;
  kind: ContractKind;
  contractId?: string;
  version?: number;
  fields: FieldDescriptor[];
  initialValues: FormValues;
  references: Partial<Record<ContractKind, ReferenceOption[]>>;
}

const asList = (value: string | string[] | undefined) => (Array.isArray(value) ? value : value ? [value] : []);

export function ContractForm({ tenantId, kind, contractId, version, fields, initialValues, references }: Props) {
  const save = saveContractAction.bind(null, { tenantId, kind, contractId, expectedVersion: version });
  const [state, action, pending] = useActionState<ContractFormState, FormData>(save, {});
  const values = state.values ?? initialValues;

  return (
    // A new key per result remounts the inputs with the values that were submitted, or the saved version's.
    <form key={state.attempt ?? version ?? "new"} action={action} className="stack" noValidate>
      {state.formError ? (
        <p role="alert" className="error">
          {state.formError}
        </p>
      ) : null}
      {state.errors?.length ? (
        <p role="alert" className="error">
          Fix the {state.errors.length === 1 ? "field" : "fields"} marked below. Nothing was saved.
        </p>
      ) : null}
      {state.saved ? <p className="ok">Saved as version {state.saved}.</p> : null}
      {fields.map((field) => {
        const errorId = `${field.name}-error`;
        const invalid = hasFieldError(field.name, state.errors);
        const common = {
          name: field.name,
          "aria-invalid": invalid || undefined,
          "aria-describedby": invalid ? errorId : undefined,
          "aria-required": field.required || undefined,
        };
        const label = `${field.label}${field.required ? "" : " (optional)"}`;
        const control = field.control;
        const errors = <FieldErrors id={errorId} name={field.name} errors={state.errors} />;

        if (control.type === "checkboxes" || (control.type === "reference" && control.many)) {
          const options =
            control.type === "checkboxes"
              ? control.options.map((option) => ({ id: option, label: option }))
              : (references[control.kind] ?? []);
          const chosen = new Set(asList(values[field.name]));
          return (
            <fieldset key={field.name} aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined}>
              <legend>{label}</legend>
              {options.length === 0 ? <span className="muted">None in this tenant yet.</span> : null}
              {options.map((option) => (
                <label key={option.id} className="inline">
                  <input type="checkbox" name={field.name} value={option.id} defaultChecked={chosen.has(option.id)} />
                  {option.label}
                </label>
              ))}
              {errors}
            </fieldset>
          );
        }
        if (control.type === "reference" || control.type === "select") {
          const options =
            control.type === "select"
              ? control.options.map((option) => ({ id: option, label: option }))
              : (references[control.kind] ?? []);
          return (
            <label key={field.name}>
              {label}
              <select {...common} defaultValue={asList(values[field.name])[0] ?? ""}>
                <option value="">{field.required ? "Choose…" : "None"}</option>
                {options.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
              {errors}
            </label>
          );
        }
        if (control.type === "lines" || control.type === "json") {
          return (
            <label key={field.name}>
              {label}
              <span className="muted" style={{ fontWeight: 400 }}>
                {control.type === "lines" ? "One per line." : "JSON."}
              </span>
              <textarea {...common} rows={control.type === "json" ? 6 : 3} defaultValue={asList(values[field.name])[0] ?? ""} />
              {errors}
            </label>
          );
        }
        return (
          <label key={field.name}>
            {label}
            <input
              {...common}
              type="text"
              inputMode={control.type === "number" ? "decimal" : undefined}
              defaultValue={asList(values[field.name])[0] ?? ""}
            />
            {errors}
          </label>
        );
      })}
      <button type="submit" disabled={pending}>
        {pending ? "Saving…" : contractId ? "Save new version" : "Create"}
      </button>
    </form>
  );
}
