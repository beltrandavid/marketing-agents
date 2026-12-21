import { z } from "zod";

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

export function normalizeContactValue(channel: string, value: string): string {
  const trimmed = value.trim();
  if (channel === "email") return trimmed.toLowerCase();
  if (channel === "phone") return trimmed.replace(/[^\d+]/g, "");
  // A URL keeps the case of its path and query (form ids and handles can be case-sensitive);
  // only the scheme and host, which are case-insensitive, are lowercased.
  try {
    const url = new URL(trimmed);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return `${url.protocol}//${url.host}${url.pathname}${url.search}${url.hash}`;
    }
  } catch {
    // Not a URL: fall through.
  }
  return trimmed.replace(/\s+/g, " ");
}
