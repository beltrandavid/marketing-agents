import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js";
import { z } from "zod";
import { isEmailAddress } from "../config";

/**
 * Where a field value came from. External facts keep their source URL, retrieval time, and
 * snapshot hash; model-derived values keep their sources, confidence, and extractor version;
 * operator entries keep who entered them (the writer's actor).
 */
export const provenanceSchema = z.discriminatedUnion("origin", [
  z
    .object({
      origin: z.literal("external"),
      sourceUrl: z.string().url(),
      retrievedAt: z.date(),
      snapshotHash: z.string().regex(/^[a-f0-9]{64}$/, "Use a sha256 hex digest"),
    })
    .strict(),
  z
    .object({
      origin: z.literal("model"),
      sources: z.array(z.string().url()).min(1, "A model-derived value cites at least one source"),
      confidence: z.number().min(0).max(1),
      extractorVersion: z.string().min(1),
    })
    .strict(),
  z.object({ origin: z.literal("operator") }).strict(),
]);

export type Provenance = z.infer<typeof provenanceSchema>;

/** One field value with its provenance, as written to the entity store. */
export const sourcedFieldSchema = z
  .object({ field: z.string().min(1), value: z.unknown(), provenance: provenanceSchema })
  .strict();

export type SourcedField = z.infer<typeof sourcedFieldSchema>;

/** Lowercase host without `www.`, from a URL, bare domain, or email address. Returns null when none can be read. */
export function normalizeDomain(input: string): string | null {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return null;
  const fromEmail = trimmed.includes("@") && !trimmed.includes("/") ? trimmed.split("@").pop()! : trimmed;
  let host: string;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(fromEmail) ? fromEmail : `https://${fromEmail}`).hostname;
  } catch {
    return null;
  }
  host = host.replace(/^www\./, "").replace(/\.$/, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
}

/**
 * Hosts where many businesses have pages under one domain (facebook.com/alpha, yelp.com/biz/beta).
 * Such a host names the platform, not the business, so it must not serve as an identity key.
 */
const SHARED_PLATFORM_HOSTS = [
  "facebook.com",
  "fb.com",
  "instagram.com",
  "linkedin.com",
  "x.com",
  "twitter.com",
  "tiktok.com",
  "youtube.com",
  "pinterest.com",
  "threads.net",
  "yelp.com",
  "google.com",
  "g.page",
  "goo.gl",
  "linktr.ee",
  "etsy.com",
  "nextdoor.com",
  "thumbtack.com",
  "houzz.com",
  "angi.com",
  "bbb.org",
  "theknot.com",
  "weddingwire.com",
  "zola.com",
  "tripadvisor.com",
];

export function isSharedPlatformHost(host: string): boolean {
  const normalized = host.toLowerCase().replace(/\.$/, "");
  return SHARED_PLATFORM_HOSTS.some((platform) => normalized === platform || normalized.endsWith(`.${platform}`));
}

/** Lowercase, accent-free, punctuation-free name with trailing legal forms removed, for review matching only. */
export function normalizeOrganizationName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    // Keep letters and digits of every script, so 東京ホテル and 大阪会場 stay distinct.
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    // Only trailing legal forms: "Solutions LLC" matches "Solutions", but "Corp Solutions" stays distinct.
    .replace(/(\s+(inc|llc|ltd|llp|corp|corporation|co|company|limited|gmbh|sa|sarl))+$/, "")
    .replace(/\s+/g, " ");
}

export interface ContactValueOptions {
  /** ISO 3166-1 country used to read a phone number written without a country code, such as `US`. */
  region?: string;
}

/**
 * The key that identifies one real destination, so consent and suppression recorded against one
 * spelling of an address apply to every spelling. Returns null when the value is not a usable
 * address on that channel.
 *
 * - phone: E.164 (`+15551234567`). Extensions are dropped, since they ring the same line. A number
 *   without a country code needs `options.region`.
 * - email: the bare address from forms such as `Jo <jo@example.com>` or `mailto:`, lowercased and validated.
 * - social: https, no `www.`, no trailing slash, no query or fragment (tracking parameters).
 * - form: https, no `www.`, no trailing slash or fragment; the path and query keep their case,
 *   since form ids can be case-sensitive.
 * - postal: case-folded, with spacing and comma spacing collapsed.
 */
export function normalizeContactValue(channel: string, value: string, options: ContactValueOptions = {}): string | null {
  const trimmed = value.normalize("NFKC").trim();
  if (!trimmed) return null;
  switch (channel) {
    case "phone":
      return normalizePhone(trimmed, options.region);
    case "email":
      return normalizeEmail(trimmed);
    case "social":
    case "form":
      return normalizeUrl(trimmed, channel === "social") ?? (channel === "social" ? normalizeText(trimmed) : null);
    default:
      return normalizeText(trimmed);
  }
}

function normalizePhone(value: string, region: string | undefined): string | null {
  const country = region && /^[A-Z]{2}$/i.test(region) ? (region.toUpperCase() as CountryCode) : undefined;
  const parsed = parsePhoneNumberFromString(value, country);
  return parsed?.isPossible() ? parsed.number : null;
}

function normalizeEmail(value: string): string | null {
  const bracketed = /<([^<>]+)>\s*$/.exec(value);
  const address = (bracketed ? bracketed[1]! : value).trim().replace(/^mailto:/i, "").split("?")[0]!.toLowerCase();
  return isEmailAddress(address) ? address : null;
}

function normalizeUrl(value: string, dropQuery: boolean): string | null {
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.replace(/^www\./, "").replace(/\.$/, "");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return null;
  const port = url.port ? `:${url.port}` : "";
  const path = url.pathname.replace(/\/+$/, "");
  return `https://${host}${port}${path}${dropQuery ? "" : url.search}`;
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/\s*,\s*/g, ", ")
    .replace(/\s+/g, " ")
    .replace(/[.,]+$/, "");
}
