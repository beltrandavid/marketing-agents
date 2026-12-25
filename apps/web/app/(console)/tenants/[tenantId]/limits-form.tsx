"use client";

import { useActionState } from "react";
import { FieldErrors, hasFieldError } from "../../field-errors";
import { setTenantLimitsAction, type LimitsState } from "./actions";

/** The stored amount with at least two decimals and every stored digit, so saving another field never rounds the cap. */
function editableUsd(stored: string): string {
  const [whole, decimals = ""] = stored.split(".");
  return `${whole}.${decimals.replace(/0+$/, "").padEnd(2, "0")}`;
}

export function LimitsForm({ tenantId, monthlyCostCapUsd, freshnessDays }: { tenantId: string; monthlyCostCapUsd: string; freshnessDays: number }) {
  const [state, action, pending] = useActionState<LimitsState, FormData>(setTenantLimitsAction.bind(null, tenantId), {});
  const values = state.values ?? { monthlyCostCapUsd: editableUsd(monthlyCostCapUsd), freshnessDays: String(freshnessDays) };
  const field = (name: "monthlyCostCapUsd" | "freshnessDays") => ({
    name,
    defaultValue: values[name],
    required: true,
    "aria-required": true,
    "aria-invalid": hasFieldError(name, state.errors) || undefined,
    "aria-describedby": hasFieldError(name, state.errors) ? `${name}-error` : undefined,
  });
  return (
    <form key={state.attempt ?? "limits"} action={action} className="stack" style={{ maxWidth: 420 }} noValidate>
      {state.saved ? <p className="ok">Limits saved.</p> : null}
      <label>
        Monthly cost cap (USD)
        <input {...field("monthlyCostCapUsd")} inputMode="decimal" />
        <FieldErrors id="monthlyCostCapUsd-error" name="monthlyCostCapUsd" errors={state.errors} />
      </label>
      <label>
        Days a source listing keeps a role active
        <input {...field("freshnessDays")} inputMode="numeric" />
        <FieldErrors id="freshnessDays-error" name="freshnessDays" errors={state.errors} />
      </label>
      <button type="submit" disabled={pending}>
        {pending ? "Saving…" : "Save limits"}
      </button>
    </form>
  );
}
