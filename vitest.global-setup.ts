import pg from "pg";
import type { TestProject } from "vitest/node";
import { runMigrations } from "./packages/db/src/migrate";

/**
 * Integration tests run against a fresh database created from the local Postgres (`npm run db:up`)
 * or the server named by TEST_DATABASE_URL, migrated from scratch on every run.
 */
const DEFAULT_ADMIN_URL = "postgres://marketing:marketing@localhost:5432/marketing_agents";
// One database per invocation, so two test runs on the same server cannot reset each other's data.
const TEST_DATABASE = `marketing_agents_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

export default async function setup(project: TestProject) {
  const adminUrl = process.env.TEST_DATABASE_URL ?? DEFAULT_ADMIN_URL;
  // Build the test URL before creating the database, so a URL the WHATWG parser rejects
  // (such as a Unix-socket path) fails here and never leaves a database behind.
  const url = new URL(adminUrl);
  url.pathname = `/${TEST_DATABASE}`;
  const databaseUrl = url.toString();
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
    await admin.query(`CREATE DATABASE ${TEST_DATABASE}`);
  } finally {
    await admin.end();
  }

  // Drop only this run's database: at the end of the run, or right away if setup fails.
  const dropDatabase = async () => {
    const cleanup = new pg.Client({ connectionString: adminUrl });
    await cleanup.connect();
    try {
      await cleanup.query(`DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`);
    } finally {
      await cleanup.end();
    }
  };

  try {
    await runMigrations(databaseUrl);
    project.provide("databaseUrl", databaseUrl);
  } catch (error) {
    await dropDatabase().catch(() => undefined);
    throw error;
  }
  return dropDatabase;
}
