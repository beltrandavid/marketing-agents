/**
 * The path to open after sign-in. Only same-site paths are kept, so a crafted link cannot send an
 * operator to another site: no scheme, no `//host`, no backslashes, and no control characters
 * (browsers drop tabs and newlines, which can turn `/\t/evil.example` into `//evil.example`).
 */
export function safeNext(value: unknown): string {
  const next = typeof value === "string" ? value : "";
  if (!next.startsWith("/") || next.startsWith("//")) return "/";
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(next)) return "/";
  return next;
}
