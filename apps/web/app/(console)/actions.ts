"use server";

import type { FieldError } from "@marketing-agents/core";
import { clearToolStop, createTenant, ValidationError } from "@marketing-agents/db";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "../../lib/db";
import { assertCanClearToolStop } from "../../lib/roles";
import { requireOperator } from "../../lib/session";

export interface CreateTenantState {
  errors?: FieldError[];
  values?: { name: string; slug: string; monthlyCostCapUsd: string };
  attempt?: number;
}

export async function createTenantAction(_state: CreateTenantState, formData: FormData): Promise<CreateTenantState> {
  const operator = await requireOperator();
  const values = {
    name: String(formData.get("name") ?? ""),
    slug: String(formData.get("slug") ?? ""),
    monthlyCostCapUsd: String(formData.get("monthlyCostCapUsd") ?? ""),
  };
  const cap = values.monthlyCostCapUsd.trim() ? Number(values.monthlyCostCapUsd) : undefined;
  if (cap !== undefined && !Number.isFinite(cap)) {
    return { errors: [{ path: "monthlyCostCapUsd", message: "Enter an amount in dollars" }], values, attempt: Date.now() };
  }
  // Choosing a cap is the same decision as changing one later, which only an admin may do.
  if (cap !== undefined && operator.role !== "admin") {
    return { errors: [{ path: "monthlyCostCapUsd", message: "Only an admin can set a cap. Leave this blank for the default." }], values, attempt: Date.now() };
  }
  let tenantId: string;
  try {
    const tenant = await createTenant(db(), { kind: "operator", id: operator.id }, {
      name: values.name,
      slug: values.slug,
      monthlyCostCapUsd: cap,
    });
    tenantId = tenant.id;
  } catch (error) {
    if (error instanceof ValidationError) return { errors: error.fieldErrors, values, attempt: Date.now() };
    throw error;
  }
  redirect(`/tenants/${tenantId}`);
}

/**
 * Admins only. Lets a tool that overran its maximum cost be called again, for every tenant. `stopId` is the stop
 * the page showed, so a page left open since an earlier stop does not clear a newer one unseen.
 */
export async function clearToolStopAction(tool: string, stopId: string): Promise<void> {
  const operator = await requireOperator();
  assertCanClearToolStop(operator);
  if (typeof tool !== "string" || !tool || typeof stopId !== "string" || !stopId) return;
  await clearToolStop(db(), { kind: "operator", id: operator.id }, tool, { stopId });
  revalidatePath("/");
}
