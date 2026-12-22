import type { FieldError } from "@marketing-agents/core";

/** Errors for one field, shown under it and linked to it with aria-describedby. */
export function FieldErrors({ id, name, errors }: { id: string; name: string; errors?: FieldError[] }) {
  const mine = (errors ?? []).filter((error) => error.path === name || error.path.startsWith(`${name}.`));
  if (mine.length === 0) return null;
  return (
    <span id={id} className="field-error" role="alert">
      {mine.map((error) => (error.path === name ? error.message : `${error.path.slice(name.length + 1)}: ${error.message}`)).join("; ")}
    </span>
  );
}

export function hasFieldError(name: string, errors?: FieldError[]): boolean {
  return (errors ?? []).some((error) => error.path === name || error.path.startsWith(`${name}.`));
}
