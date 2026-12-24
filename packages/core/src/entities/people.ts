/** Person names and addresses for identity matching only. The name as found is always kept beside these. */

// Titles before a name and letters after it say nothing about who someone is. Kept short on purpose: a word
// that is also a common surname ("Do", "Ma") is not listed. Migration 0007 repeats both lists for its backfill.
const HONORIFICS = "mr|mrs|ms|miss|mx|dr|prof|professor|sir|rev";
// A generational suffix is dropped from the name like a credential, but it tells a father from a son, so
// `personGeneration` keeps it for matching.
const GENERATIONS = "jr|sr|ii|iii|iv";
const SUFFIXES = `${GENERATIONS}|phd|md|esq|cpa|mba|dds`;
const LEADING_HONORIFICS = new RegExp(`^((${HONORIFICS}) )+(?=\\S)`);
const TRAILING_SUFFIXES = new RegExp(`( (${SUFFIXES}))+$`);
const ONLY_SUFFIXES = new RegExp(`^(${SUFFIXES})( (${SUFFIXES}))*$`);
const GENERATION = new RegExp(`^(${GENERATIONS})$`);

/** Lowercase letters and digits with single spaces: no accents, no punctuation. */
function clean(text: string): string {
  return text
    .replace(/['’.]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The cleaned name in "First Last" order without a leading honorific. Trailing suffixes are still on it. */
function orderedName(name: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  // "Last, First", but not "First Last, Jr."
  const listed = /^([^,]+),([^,]+)$/.exec(base);
  const ordered = listed && !ONLY_SUFFIXES.test(clean(listed[2]!)) ? `${listed[2]} ${listed[1]}` : base;
  return clean(ordered).replace(LEADING_HONORIFICS, "");
}

/**
 * The name two sightings of one person share: lowercase and accent-free, without punctuation, without a
 * leading honorific ("Dr. Ana Ruiz") or a trailing suffix ("John Smith Jr."), and with "Ruiz, Ana" turned
 * around. At least one word is always kept.
 */
export function normalizePersonName(name: string): string {
  return orderedName(name).replace(TRAILING_SUFFIXES, "");
}

/**
 * The generational suffix a name ends with ("jr", "sr", "ii", "iii", "iv"), or "" when it has none. Two names
 * that `normalizePersonName` makes equal but that differ here ("Jim Koons" and "Jim Koons Jr.") may be a
 * parent and a child, so they are close names and never the same name.
 */
export function personGeneration(name: string): string {
  const suffixes = TRAILING_SUFFIXES.exec(orderedName(name))?.[0].trim().split(" ") ?? [];
  return suffixes.find((word) => GENERATION.test(word)) ?? "";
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

/**
 * The forms of a name that `isNameVariant` reads as one person, for comparing names that are only kept as
 * hashes: the first and last word, and that name with every shortened first word ("j ortiz", "jo ortiz", ...).
 * Two names of two words or more are variants exactly when one's `name` is the other's `name` or among the
 * other's `shortened`. A one-word name has only itself.
 */
export function personNameForms(name: string): { name: string; shortened: string[] } {
  const words = normalizePersonName(name).split(" ");
  if (words.length < 2) return { name: words[0]!, shortened: [] };
  const first = [...words[0]!];
  const last = words.at(-1)!;
  return {
    name: `${words[0]} ${last}`,
    shortened: first.slice(0, -1).map((_, index) => `${first.slice(0, index + 1).join("")} ${last}`),
  };
}

// Mailboxes that a team reads. Like a main phone line, one of these on two records does not make them one person.
const SHARED_MAILBOXES = new Set([
  "accounting", "accounts", "admin", "billing", "bookings", "careers", "contact", "contactus", "customerservice", "enquiries", "events",
  "frontdesk", "hello", "help", "hr", "info", "inquiries", "internet", "internetsales", "jobs", "mail", "marketing", "office", "orders",
  "parts", "reception", "reservations", "sales", "service", "support", "team", "webmaster",
]);

/** Whether a normalized email address is a mailbox shared by a team ("office@", "sales@") and not one person's. */
export function isSharedMailbox(email: string): boolean {
  const local = email.slice(0, email.lastIndexOf("@")).toLowerCase();
  return SHARED_MAILBOXES.has(local.replace(/[^a-z]/g, ""));
}
