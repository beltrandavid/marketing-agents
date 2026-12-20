import { DBOS } from "@dbos-inc/dbos-sdk";
import type { DatabaseHandle } from "@marketing-agents/db";

/**
 * Process-wide handles for workflow code. DBOS replays workflow functions after a restart, so
 * they reach the database through this module instead of taking a connection as an argument.
 */
let database: DatabaseHandle | undefined;

export function setWorkerDatabase(handle: DatabaseHandle): void {
  database = handle;
}

export function workerDatabase(): DatabaseHandle {
  if (!database) throw new Error("Worker database is not set; call setWorkerDatabase at start-up");
  return database;
}

/** Configure and launch DBOS on the given Postgres. Workflows must be registered (imported) first. */
export async function launchWorkflows(options: { systemDatabaseUrl: string; name?: string }): Promise<void> {
  DBOS.setConfig({
    name: options.name ?? "marketing-agents-worker",
    systemDatabaseUrl: options.systemDatabaseUrl,
    logLevel: process.env.DBOS_LOG_LEVEL ?? "warn",
  });
  await DBOS.launch();
}

export async function shutdownWorkflows(): Promise<void> {
  await DBOS.shutdown();
}
