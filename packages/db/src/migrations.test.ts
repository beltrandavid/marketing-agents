import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { normalizePersonName, personMatchKey } from "@marketing-agents/core";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { openDatabase, type DatabaseHandle } from "./client";
import { migrationsFolder, runMigrations } from "./migrate";
import { recordConsent } from "./repositories/consent";
import { writeOrganization } from "./repositories/entities";
import { erasePerson, writePerson } from "./repositories/people";
import { createTenant } from "./repositories/tenants";
import * as schema from "./schema";
import { externalSource, testAgent, testErasureMarkerKey, testOperator } from "./testing";
import { tenantContext } from "./tenant-context";

/**
 * The other test files connect as the superuser that created their database, which hides anything only a
 * superuser may do. Neon gives no superuser, so this file migrates a database as a plain owner role, and then
 * works in it as a second role that owns nothing, the way the apps will connect once they have their own role.
 */

const suffix = randomUUID().slice(0, 8);
const ownerRole = `msf_owner_${suffix}`;
const appRole = `msf_app_${suffix}`;
const database = `msf_plain_roles_${suffix}`;
const password = `pw_${randomUUID().replaceAll("-", "")}`;

const urlFor = (role: string | null, databaseName: string) => {
  const url = new URL(inject("databaseUrl"));
  if (role) {
    url.username = role;
    url.password = password;
  }
  url.pathname = `/${databaseName}`;
  return url.toString();
};

async function asAdmin<T>(databaseName: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: databaseName === "" ? inject("databaseUrl") : urlFor(null, databaseName) });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

let owner: DatabaseHandle;
let app: DatabaseHandle;

beforeAll(async () => {
  await asAdmin("", async (admin) => {
    await admin.query(`CREATE ROLE ${ownerRole} LOGIN NOSUPERUSER PASSWORD '${password}'`);
    await admin.query(`CREATE ROLE ${appRole} LOGIN NOSUPERUSER PASSWORD '${password}'`);
    await admin.query(`CREATE DATABASE ${database} OWNER ${ownerRole}`);
  });
  // The extension is the one thing a platform installs for the owner; Neon does the same.
  await asAdmin(database, (admin) => admin.query("CREATE EXTENSION IF NOT EXISTS postgis"));
  await runMigrations(urlFor(ownerRole, database));
  owner = openDatabase(urlFor(ownerRole, database), { max: 3, erasureMarkerKey: testErasureMarkerKey });
  app = openDatabase(urlFor(appRole, database), { max: 3, erasureMarkerKey: testErasureMarkerKey });
  await owner.db.execute(sql.raw(`GRANT USAGE ON SCHEMA public TO ${appRole}`));
  await owner.db.execute(sql.raw(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${appRole}`));
  await owner.db.execute(sql.raw(`GRANT EXECUTE ON FUNCTION erase_person(uuid, uuid, text) TO ${appRole}`));
});

afterAll(async () => {
  await owner?.close();
  await app?.close();
  await asAdmin("", async (admin) => {
    await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin.query(`DROP ROLE IF EXISTS ${appRole}`);
    await admin.query(`DROP ROLE IF EXISTS ${ownerRole}`);
  });
});

/** A person with an email and a consent record whose evidence names them. */
async function personWithEvidence(handle: DatabaseHandle, slug: string) {
  const tenant = await createTenant(handle.db, testOperator, { slug: `${slug}-${suffix}`, name: slug });
  const ctx = tenantContext(tenant.id, testAgent);
  const operator = tenantContext(tenant.id, testOperator);
  const page = `https://${slug}.example/team`;
  const organization = await writeOrganization(handle.db, ctx, { fields: [{ field: "name", value: `${slug} Co`, provenance: externalSource(page) }] });
  if (organization.outcome !== "created") throw new Error("setup");
  const person = await writePerson(handle.db, ctx, {
    fields: [{ field: "fullName", value: "Avery Stone", provenance: externalSource(page) }],
    contactPoints: [{ channel: "email", value: `avery@${slug}.example`, obtainedVia: "published_on_business_site", permittedUses: ["marketing"], provenance: externalSource(page) }],
    role: { organizationId: organization.organizationId, title: "Owner", source: externalSource(page) },
  });
  if (person.outcome !== "created") throw new Error("setup");
  const [point] = await handle.db.select().from(schema.contactPoints).where(sql`${schema.contactPoints.personId} = ${person.personId}`);
  await recordConsent(handle.db, operator, point!.id, {
    action: "grant",
    basis: "express_consent",
    purpose: "marketing",
    channel: "email",
    jurisdiction: "US-CA",
    evidence: { typedName: "Avery Stone" },
    effectiveAt: new Date(Date.now() - 60_000),
  });
  return { ctx, operator, personId: person.personId, pointId: point!.id };
}

const evidenceOf = async (handle: DatabaseHandle, pointId: string) =>
  (await handle.db.select().from(schema.consentRecords).where(sql`${schema.consentRecords.contactPointId} = ${pointId}`)).map((row) => row.evidence);

describe("msf WI-21-T08: migrations and erasure work for database roles that are not superusers", () => {
  it("applies every migration as a plain owner role, and erases a person as that role", async () => {
    const roles = await owner.db.execute<{ rolsuper: boolean }>(sql`SELECT rolsuper FROM pg_roles WHERE rolname = current_user`);
    expect(roles.rows[0]!.rolsuper).toBe(false);
    const { operator, personId, pointId } = await personWithEvidence(owner, "plainowner");
    expect(await erasePerson(owner.db, operator, personId)).toMatchObject({ contactPoints: 1, roles: 1 });
    expect(await evidenceOf(owner, pointId)).toEqual([{ erased: true }]);
    // The marker does not outlive the erasure: the owner's next statement in the same transaction is refused
    // again. The person erased here exists, because the function returns before it sets the marker for one who
    // does not, and the check would then pass whatever the function left behind.
    const second = await personWithEvidence(owner, "plainowner2");
    const after = await owner.db
      .transaction(async (tx) => {
        const erased = await tx.execute<{ erased: unknown }>(sql`SELECT erase_person(${second.operator.tenantId}::uuid, ${second.personId}::uuid, 'operator:test') AS erased`);
        expect(erased.rows[0]!.erased).not.toBeNull();
        await tx.execute(sql`DELETE FROM field_provenance WHERE tenant_id = ${second.operator.tenantId}`);
      })
      .then(
        () => "accepted",
        (error: { cause?: { message?: string } }) => error.cause?.message ?? String(error),
      );
    expect(after).toMatch(/append-only/);
  });

  it("computes name keys in the backfill exactly as the application does", async () => {
    const names = [
      "Dr. Ana Ruiz",
      "Mr. John Smith Jr.",
      "John Smith, Jr.",
      "Ruiz, Ana",
      "O’Brien, Seán",
      "Smith, John, PhD",
      "José O'Neil-Ortiz",
      "María  Núñez",
      "Straße Müller Jr.",
      "Dr.",
      "Cher",
      "Miss Li",
      "J. Ortiz",
      "Prof. Dr. Anne-Marie de la Cruz III",
      "Garcia MD, Jose",
      "山田 太郎",
    ];
    const tenant = await createTenant(owner.db, testOperator, { slug: `names-${suffix}`, name: "Names" });
    for (const fullName of names) {
      await owner.db.insert(schema.people).values({ tenantId: tenant.id, fullName, normalizedName: "stale", matchKey: "stale", createdBy: "operator:test" });
    }
    const statements = readFileSync(path.join(migrationsFolder, "0007_erasure_locks_and_cleanup.sql"), "utf8").split("--> statement-breakpoint");
    const backfill = statements.filter((statement) => statement.includes('UPDATE "people"'));
    expect(backfill).toHaveLength(1);
    await owner.db.execute(sql.raw(backfill[0]!));
    const rows = await owner.db.select().from(schema.people).where(sql`${schema.people.tenantId} = ${tenant.id}`);
    expect(rows.map((row) => [row.fullName, row.normalizedName, row.matchKey]).sort()).toEqual(
      names.map((fullName) => [fullName, normalizePersonName(fullName), personMatchKey(fullName)]).sort(),
    );
  });

  it("lets a role that owns nothing erase through the function, and change the ledgers no other way", async () => {
    const { ctx, operator, personId, pointId } = await personWithEvidence(app, "plainapp");
    const refusal = (statement: ReturnType<typeof sql>) =>
      app.db
        .transaction(async (tx) => {
          await tx.execute(sql`SET LOCAL marketing.erasing = 'on'`);
          await tx.execute(statement);
        })
        .then(
          () => "accepted",
          (error: { cause?: { message?: string } }) => error.cause?.message ?? String(error),
        );
    expect(await refusal(sql`UPDATE consent_records SET evidence = '{"erased": true}' WHERE tenant_id = ${ctx.tenantId}`)).toMatch(/append-only/);
    expect(await refusal(sql`DELETE FROM field_provenance WHERE tenant_id = ${ctx.tenantId}`)).toMatch(/append-only/);
    expect(await evidenceOf(app, pointId)).toEqual([{ typedName: "Avery Stone" }]);

    expect(await erasePerson(app.db, operator, personId)).toMatchObject({ contactPoints: 1, roles: 1 });
    expect(await evidenceOf(app, pointId)).toEqual([{ erased: true }]);
    expect(await app.db.select().from(schema.people).where(sql`${schema.people.tenantId} = ${ctx.tenantId}`)).toEqual([]);
  });
});
