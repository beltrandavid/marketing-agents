import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

export type Database = NodePgDatabase<typeof schema>;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
/** Anything a repository function can run queries on: the database or an open transaction. */
export type Queryable = Database | Transaction;

export interface DatabaseHandle {
  db: Database;
  pool: pg.Pool;
  close: () => Promise<void>;
}

// The key for erased-person markers, per open database. Repository functions take the database, not the
// handle, so the key is looked up from it; a transaction is another object and is handed the key by its caller.
const erasureKeys = new WeakMap<Database, string>();

/**
 * Open a pooled connection. Use the pooled URL on Vercel and the direct one in the worker. `erasureMarkerKey`
 * is ERASURE_MARKER_KEY from the configuration: writing or erasing a person fails without it.
 */
export function openDatabase(connectionString: string, options: { max?: number; erasureMarkerKey?: string } = {}): DatabaseHandle {
  const pool = new pg.Pool({ connectionString, max: options.max ?? 10 });
  pool.on("error", (error) => console.error("postgres pool error", error.message));
  const db = drizzle(pool, { schema });
  if (options.erasureMarkerKey) erasureKeys.set(db, options.erasureMarkerKey);
  return { db, pool, close: () => pool.end() };
}

/** The key this database was opened with. People cannot be written or erased without it, so its absence is an error. */
export function erasureMarkerKey(db: Database): string {
  const key = erasureKeys.get(db);
  if (!key) throw new Error("This database was opened without ERASURE_MARKER_KEY, so people cannot be compared with those who were erased");
  return key;
}
