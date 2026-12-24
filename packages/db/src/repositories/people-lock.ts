import { sql } from "drizzle-orm";
import type { Transaction } from "../client";

/** One writer at a time per tenant for people and their roles, so two sources cannot both create the same person. */
export async function lockPeople(tx: Transaction, tenantId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`people:${tenantId}`}))`);
}
