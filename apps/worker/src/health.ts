import pg from "pg";

/** Confirms the worker can reach Postgres and that PostGIS is installed. */
export async function checkDatabase(databaseUrl: string): Promise<{ postgis: string }> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query("CREATE EXTENSION IF NOT EXISTS postgis");
    const result = await client.query<{ version: string }>("SELECT postgis_version() AS version");
    return { postgis: result.rows[0]?.version ?? "unknown" };
  } finally {
    await client.end();
  }
}
