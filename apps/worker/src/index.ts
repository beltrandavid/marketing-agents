import { loadRuntimeConfig } from "@marketing-agents/core";
import { checkDatabase } from "./health";

// Durable workflows (DBOS) and agent loops arrive with the platform and discovery slices.
const config = loadRuntimeConfig(process.env);
const { postgis } = await checkDatabase(config.DATABASE_URL);
console.info(`worker ready: database reachable, PostGIS ${postgis}`);
