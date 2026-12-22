import { ValidationError } from "./errors";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The one spelling of a record id: a hyphenated UUID in lowercase. Postgres also accepts other
 * spellings (uppercase, no hyphens, braces), which would name the same row but give a different
 * advisory-lock key or map key, so anything else is rejected.
 */
export function canonicalId(id: string, path = "id"): string {
  if (!UUID.test(id)) throw new ValidationError([{ path, message: "Not a valid id" }]);
  return id.toLowerCase();
}
