import { randomUUID } from "node:crypto";
import type { Actor } from "@marketing-agents/core";
import { inject } from "vitest";
import { openDatabase, type DatabaseHandle } from "./client";
import { createTenant } from "./repositories/tenants";
import { tenantContext, type TenantContext } from "./tenant-context";

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

/** Test helpers. Each test makes its own tenants, so files can run in parallel on one database. */

export const testOperator: Actor = { kind: "operator", id: "00000000-0000-4000-8000-000000000001" };
export const testAgent: Actor = { kind: "agent", id: "test-agent", version: "0.0.0" };

/** A fixed key for erased-person markers, so every test database handle compares names the same way. */
export const testErasureMarkerKey = "test-key-for-erased-person-markers-0123456789";

export function openTestDatabase(): DatabaseHandle {
  return openDatabase(inject("databaseUrl"), { max: 10, erasureMarkerKey: testErasureMarkerKey });
}

export async function makeTenant(handle: DatabaseHandle, actor: Actor = testAgent): Promise<TenantContext> {
  const suffix = randomUUID().slice(0, 8);
  const tenant = await createTenant(handle.db, testOperator, { slug: `test-${suffix}`, name: `Test tenant ${suffix}` });
  return tenantContext(tenant.id, actor);
}

/** The same tenant, acting as an operator: approvals, erasure and limits are an operator's to make. */
export function asOperator(ctx: TenantContext): TenantContext {
  return tenantContext(ctx.tenantId, testOperator);
}

export function snapshotHash(seed: string): string {
  return seed.padEnd(64, "0").replace(/[^a-f0-9]/g, "a").slice(0, 64);
}

export function externalSource(url: string, retrievedAt = new Date("2026-12-01T00:00:00Z")) {
  return { origin: "external" as const, sourceUrl: url, retrievedAt, snapshotHash: snapshotHash(url.length.toString(16)) };
}
