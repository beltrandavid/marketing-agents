"use client";

import { useActionState } from "react";
import { FieldErrors, hasFieldError } from "../../field-errors";
import { setTenantLimitsAction, type LimitsState } from "./actions";

export function LimitsForm({ tenantId, monthlyCostCapUsd, freshnessDays }: { tenantId: string; monthlyCostCapUsd: string; freshnessDays: number }) {
  const [state, action, pending] = useActionState<LimitsState, FormData>(setTenantLimitsAction.bind(null, tenantId), {});
  const values = state.values ?? { monthlyCostCapUsd: Number(monthlyCostCapUsd).toFixed(2), freshnessDays: String(freshnessDays) };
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
