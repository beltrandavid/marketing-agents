import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadRootEnvFiles, loadRuntimeConfig } from "@marketing-agents/core";
import { checkDatabase } from "./health";

// Durable workflows (DBOS) and agent loops arrive with the platform and discovery slices.
loadRootEnvFiles(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.."));
const config = loadRuntimeConfig(process.env);
const { postgis } = await checkDatabase(config.DATABASE_URL);
console.info(`worker ready: database reachable, PostGIS ${postgis}`);
