"use client";

import { useActionState } from "react";
import { createTenantAction, type CreateTenantState } from "./actions";
import { FieldErrors, hasFieldError } from "./field-errors";

export function CreateTenantForm() {
  const [state, action, pending] = useActionState<CreateTenantState, FormData>(createTenantAction, {});
  const field = (name: "name" | "slug" | "monthlyCostCapUsd") => ({
    name,
    defaultValue: state.values?.[name],
    "aria-invalid": hasFieldError(name, state.errors) || undefined,
    "aria-describedby": hasFieldError(name, state.errors) ? `${name}-error` : undefined,
  });
  return (
    <form key={state.attempt ?? "new"} action={action} className="stack" style={{ maxWidth: 420 }} noValidate>
      <label>
        Business name
        <input {...field("name")} required aria-required="true" />
        <FieldErrors id="name-error" name="name" errors={state.errors} />
      </label>
      <label>
        Slug
        <input {...field("slug")} required aria-required="true" placeholder="focus-on-you-photography" />
        <FieldErrors id="slug-error" name="slug" errors={state.errors} />
      </label>
      <label>
        Monthly cost cap (USD; $100 when left blank)
        <input {...field("monthlyCostCapUsd")} inputMode="decimal" />
        <FieldErrors id="monthlyCostCapUsd-error" name="monthlyCostCapUsd" errors={state.errors} />
      </label>
      <button type="submit" disabled={pending}>
        {pending ? "Creating…" : "Create tenant"}
      </button>
    </form>
  );
}
