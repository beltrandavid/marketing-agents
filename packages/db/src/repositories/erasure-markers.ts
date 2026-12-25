import { createHmac } from "node:crypto";
import { personNameForms } from "@marketing-agents/core";
import { and, eq, inArray, or } from "drizzle-orm";
import { erasureMarkerKey, type Database, type Transaction } from "../client";
import { erasedPersonMarkers, erasureKeyCheck } from "../schema";
import type { TenantContext } from "../tenant-context";

/**
 * What is remembered of an erased person (REQ-026): keyed hashes of their names, compared with every later
 * candidate. Every way of storing a person goes through here, so that none of them stores an erased one unasked.
 */

/** The review reason for a candidate who may be someone who asked to be erased. */
export const ERASED_NAME = "erased_name";

/**
 * A keyed hash that stands for an erased person's name at one organization, or at none. The key is not in the
 * database, so the stored hashes alone do not give a name back, and two tenants' hashes of one name differ.
 */
const markerHash = (key: string, tenantId: string, organizationId: string | null, form: string) =>
  createHmac("sha256", key).update(["erased-person-marker:v1", tenantId, organizationId ?? "", form].join("\n")).digest("hex");

/**
 * What a rejected candidate who may be an erased person is filed under, in place of the key that names them:
 * a keyed hash of the name, organization, title and generation the candidate was listed with. The key's other
 * parts are the candidate's own addresses, and none of them goes into what is kept.
 */
export const erasedCandidateKey = (key: string, tenantId: string, candidateKey: string) => {
  const listed = candidateKey.split("|").filter((part, index) => index < 3 || part.startsWith("generation:"));
  return `erased:${createHmac("sha256", key).update(["erased-candidate-key:v2", tenantId, ...listed].join("\n")).digest("hex")}`;
};

const verified = new WeakMap<Database, Promise<string>>();

async function checkKey(db: Database): Promise<string> {
  const key = erasureMarkerKey(db);
  // The first process to use a database records a value made from its key. The value says nothing about a name.
  const mine = createHmac("sha256", key).update("erasure-marker-key-check:v1").digest("hex");
  await db.insert(erasureKeyCheck).values({ keyCheck: mine }).onConflictDoNothing();
  const [stored] = await db.select({ keyCheck: erasureKeyCheck.keyCheck }).from(erasureKeyCheck);
  if (stored?.keyCheck !== mine) {
    throw new Error(
      "ERASURE_MARKER_KEY is not the key this database was first used with. Erased people would not be recognized, so people cannot be written or erased. Give the worker and the console the same key",
    );
  }
  return key;
}

/**
 * The key for erased-person markers, once it is known to be the one this database was first used with. With two
 * keys in use, one process would hash a name differently and store an erased person again without an error, so
 * a process holding another key is refused. Checked once per open database.
 */
export function verifiedErasureKey(db: Database): Promise<string> {
  let pending = verified.get(db);
  if (!pending) {
    pending = checkKey(db);
    verified.set(db, pending);
    // A failure is not remembered: the key may be corrected, or the database may only have been unreachable.
    pending.catch(() => {
      if (verified.get(db) === pending) verified.delete(db);
    });
  }
  return pending;
}

/** Marker rows for every name an erased person was stored under, at each organization given and at none. */
export function markersFor(key: string, tenantId: string, names: string[], organizationIds: string[]) {
  const places = [null, ...new Set(organizationIds)];
  const rows = new Map<string, { tenantId: string; nameHash: string; form: "name" | "short" }>();
  for (const fullName of names) {
    const forms = personNameForms(fullName);
    if (!forms.name) continue;
    for (const organizationId of places) {
      for (const [form, values] of [["name", [forms.name]], ["short", forms.shortened]] as const) {
        for (const value of values) {
          const nameHash = markerHash(key, tenantId, organizationId, value);
          rows.set(`${form}:${nameHash}`, { tenantId, nameHash, form });
        }
      }
    }
  }
  return [...rows.values()];
}

/**
 * Whether a name is the name, or a shortened or longer form of it, of someone erased from the given organization
 * (or, with no organization, of anyone erased in the tenant). The comparison is the one `isNameVariant` makes,
 * done on hashes.
 */
export async function namedLikeErased(
  tx: Transaction,
  ctx: TenantContext,
  key: string,
  fullName: string,
  organizationId: string | null,
): Promise<boolean> {
  const forms = personNameForms(fullName);
  const hash = (form: string) => markerHash(key, ctx.tenantId, organizationId, form);
  const shortened = forms.shortened.map(hash);
  const [marker] = await tx
    .select({ id: erasedPersonMarkers.id })
    .from(erasedPersonMarkers)
    .where(
      and(
        eq(erasedPersonMarkers.tenantId, ctx.tenantId),
        or(
          // The erased name itself, or the erased name shortened to this one.
          eq(erasedPersonMarkers.nameHash, hash(forms.name)),
          // This name shortened to the erased one's.
          shortened.length > 0 ? and(eq(erasedPersonMarkers.form, "name"), inArray(erasedPersonMarkers.nameHash, shortened)) : undefined,
        ),
      ),
    )
    .limit(1);
  return Boolean(marker);
}
