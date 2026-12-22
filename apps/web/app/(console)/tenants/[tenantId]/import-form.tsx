"use client";

import { useActionState } from "react";
import { importContractAction, type ImportState } from "./actions";

export function ImportContractForm({ tenantId }: { tenantId: string }) {
  const [state, action, pending] = useActionState<ImportState, FormData>(importContractAction.bind(null, tenantId), {});
  return (
    <form key={state.attempt ?? 0} action={action} className="stack" style={{ maxWidth: 560 }}>
      <label>
        Exported file
        <input type="file" name="file" accept="application/json,.json" />
      </label>
      <label>
        Or paste the JSON
        <textarea name="json" rows={5} defaultValue={state.json ?? ""} />
      </label>
      {state.formError ? (
        <p role="alert" className="error">
          {state.formError}
        </p>
      ) : null}
      {state.errors?.length ? (
        <ul role="alert" className="error">
          {state.errors.map((error) => (
            <li key={`${error.path}-${error.message}`}>
              {error.path || "file"}: {error.message}
            </li>
          ))}
        </ul>
      ) : null}
      <button type="submit" disabled={pending}>
        {pending ? "Importing…" : "Import"}
      </button>
    </form>
  );
}
