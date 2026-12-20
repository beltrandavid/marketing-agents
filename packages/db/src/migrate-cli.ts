import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadRuntimeConfig } from "@marketing-agents/core";
import { loadRootEnvFiles } from "@marketing-agents/core/env-files";
import { runMigrations } from "./migrate";

loadRootEnvFiles(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.."));
const config = loadRuntimeConfig(process.env);
await runMigrations(config.DBOS_SYSTEM_DATABASE_URL ?? config.DATABASE_URL);
console.info("migrations applied");
