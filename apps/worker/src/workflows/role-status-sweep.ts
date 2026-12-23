import { DBOS } from "@dbos-inc/dbos-sdk";
import type { Actor } from "@marketing-agents/core";
import { listTenants, sweepRoleStatus, tenantContext } from "@marketing-agents/db";
import { workerDatabase } from "../runtime";

/**
 * The daily expiry sweep (REQ-026). A role stays active only while a source has listed it within the
 * tenant's freshness window, and nothing else happens on the day that window runs out, so this
 * workflow moves such roles to unknown and writes the status event. It is idempotent: a second run
 * on the same day changes nothing.
 */

export const ROLE_STATUS_SWEEP = "role-status-sweep";

const sweepActor: Actor = { kind: "service", id: ROLE_STATUS_SWEEP, version: "1" };

const retried = (name: string) => ({ name, retriesAllowed: true, maxAttempts: 5, intervalSeconds: 2, backoffRate: 2 });

/** What a run may be limited to. The daily schedule passes nothing and sweeps every tenant. */
export interface RoleStatusSweepScope {
  tenantIds?: string[];
}

async function roleStatusSweepWorkflow(scheduledDate: Date, scope?: RoleStatusSweepScope | null): Promise<void> {
  const tenantIds =
    scope?.tenantIds ??
    (await DBOS.runStep(async () => (await listTenants(workerDatabase().db)).map((tenant) => tenant.id), retried("list-tenants")));
  // DBOS stores workflow arguments as JSON, so a replayed run gets the date back as text.
  const scheduled = new Date(scheduledDate).getTime();
  const failed: string[] = [];
  for (const tenantId of tenantIds) {
    // A run that executes late (a backfill, or one recovered after an outage) decides with the time it runs at,
    // read inside the step. Its scheduled date would give an older cutoff and could bring back a role that a
    // later run had already expired.
    try {
      await DBOS.runStep(
        () => sweepRoleStatus(workerDatabase().db, tenantContext(tenantId, sweepActor), new Date(Math.max(scheduled, Date.now()))),
        retried(`sweep-${tenantId}`),
      );
    } catch {
      // One tenant that keeps failing must not leave the tenants after it unswept. The run still fails below.
      failed.push(tenantId);
    }
  }
  if (failed.length > 0) throw new Error(`Role status sweep failed for ${failed.length} of ${tenantIds.length} tenants: ${failed.join(", ")}`);
}

export const roleStatusSweep = DBOS.registerWorkflow(roleStatusSweepWorkflow, { name: "roleStatusSweep" });

/** Register the daily schedule. Call after the workflows are launched; applying it again changes nothing. */
export async function scheduleRoleStatusSweep(): Promise<void> {
  await DBOS.applySchedules([{ scheduleName: ROLE_STATUS_SWEEP, workflowFn: roleStatusSweep, schedule: "15 9 * * *", cronTimezone: "UTC" }]);
}
