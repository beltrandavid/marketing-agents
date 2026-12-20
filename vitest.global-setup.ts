import pg from "pg";
import type { TestProject } from "vitest/node";
import { runMigrations } from "./packages/db/src/migrate";

/**
 * Integration tests run against a fresh database created from the local Postgres (`npm run db:up`)
 * or the server named by TEST_DATABASE_URL, migrated from scratch on every run.
 */
const DEFAULT_ADMIN_URL = "postgres://marketing:marketing@localhost:5432/marketing_agents";
const TEST_DATABASE = "marketing_agents_test";

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

export default async function setup(project: TestProject) {
  const adminUrl = process.env.TEST_DATABASE_URL ?? DEFAULT_ADMIN_URL;
  const admin = new pg.Client({ connectionString: adminUrl });
  try {
    await admin.connect();
  } catch (error) {
    throw new Error(
      `Integration tests need Postgres with PostGIS. Run \`npm run db:up\` or set TEST_DATABASE_URL. (${(error as Error).message})`,
      { cause: error },
    );
  }
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DATABASE}`);
  } finally {
    await admin.end();
  }
  const url = new URL(adminUrl);
  url.pathname = `/${TEST_DATABASE}`;
  await runMigrations(url.toString());
  project.provide("databaseUrl", url.toString());
}
