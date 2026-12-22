"use server";

import type { FieldError } from "@marketing-agents/core";
import { createTenant, ValidationError } from "@marketing-agents/db";
import { redirect } from "next/navigation";
import { db } from "../../lib/db";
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
