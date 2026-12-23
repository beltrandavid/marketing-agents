/** Person names for identity matching only. The name as found is always kept beside these. */

/** Lowercase, accent-free name without punctuation, with single spaces. */
export function normalizePersonName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’.]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * A coarse key that a name and its variants share: first initial and last word. It narrows the
 * search for possible matches; `isNameVariant` decides.
 */
export function personMatchKey(name: string): string {
  const words = normalizePersonName(name).split(" ");
  return words.length < 2 ? words[0]! : `${[...words[0]!][0]} ${words.at(-1)}`;
}

/**
 * Whether two different spellings could be one person: the same last word, and a first word that is
 * the same as, or a shortened form of, the other ("J. Ortiz", "Jon Ortiz", "Jonathan Ortiz").
 * Nicknames that are not a prefix ("Bob" and "Robert") are not recognised.
 */
export function isNameVariant(a: string, b: string): boolean {
  const left = normalizePersonName(a).split(" ");
  const right = normalizePersonName(b).split(" ");
  if (left.length < 2 || right.length < 2 || left.at(-1) !== right.at(-1)) return false;
  return left[0]!.startsWith(right[0]!) || right[0]!.startsWith(left[0]!);
}
