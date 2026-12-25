import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadWorkerConfig } from "@marketing-agents/core";
import { loadRootEnvFiles } from "@marketing-agents/core/env-files";
import { openDatabase, verifiedErasureKey } from "@marketing-agents/db";
import { checkDatabase } from "./health";
import { launchWorkflows, setWorkerDatabase, shutdownWorkflows } from "./runtime";
// Importing a workflow module registers it with DBOS; register every workflow before launch.
import "./workflows/metered-run";
import { scheduleRoleStatusSweep } from "./workflows/role-status-sweep";

loadRootEnvFiles(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.."));
const config = loadWorkerConfig(process.env);
// The worker uses the direct (unpooled) connection: DBOS needs session features a pooler drops.
const directUrl = config.DBOS_SYSTEM_DATABASE_URL ?? config.DATABASE_URL;
const { postgis } = await checkDatabase(directUrl);
const database = openDatabase(directUrl, { erasureMarkerKey: config.ERASURE_MARKER_KEY });
// Stop here if the console and the worker were given different keys, before anything writes a person.
await verifiedErasureKey(database.db);
setWorkerDatabase(database);
await launchWorkflows({ systemDatabaseUrl: directUrl });
await scheduleRoleStatusSweep();
console.info(`worker ready: database reachable, PostGIS ${postgis}, durable workflows running`);

async function stop(signal: string) {
  console.info(`worker stopping on ${signal}`);
  await shutdownWorkflows();
  await database.close();
  process.exit(0);
}
process.once("SIGTERM", () => void stop("SIGTERM"));
process.once("SIGINT", () => void stop("SIGINT"));
