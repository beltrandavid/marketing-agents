import { openDatabase, type DatabaseHandle } from "@marketing-agents/db";
import { webConfig } from "./env";

// One pool per server process. On Vercel, DATABASE_URL is Neon's pooled connection string.
const globalForDb = globalThis as unknown as { consoleDatabase?: DatabaseHandle };

export function consoleDatabase(): DatabaseHandle {
  globalForDb.consoleDatabase ??= openDatabase(webConfig().DATABASE_URL, { max: 5, erasureMarkerKey: webConfig().ERASURE_MARKER_KEY });
  return globalForDb.consoleDatabase;
}

export function db() {
  return consoleDatabase().db;
}
