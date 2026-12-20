import { contractKindLabels, type ContractKind } from "@marketing-agents/core";
import { getTenant, listContracts, TenantRequiredError, type ContractVersionRow, type TenantContext } from "@marketing-agents/db";
import { notFound } from "next/navigation";
import { db } from "./db";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ids in URLs are checked before any query, so a malformed one is a 404, not a database error. */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}

export function contractLabel(row: Pick<ContractVersionRow, "kind" | "data" | "contractId">): string {
  const name = (row.data as { name?: unknown }).name;
  return typeof name === "string" && name ? name : `${contractKindLabels[row.kind]} ${row.contractId.slice(0, 8)}`;
}

/** The caller's tenant, or a 404 for an unknown or malformed id. */
export async function tenantOr404(ctx: TenantContext) {
  try {
    const tenant = await getTenant(db(), ctx);
    if (!tenant) notFound();
    return tenant;
  } catch (error) {
    if (error instanceof TenantRequiredError) notFound();
    throw error;
  }
}

export async function referenceOptions(ctx: TenantContext) {
  const rows = await listContracts(db(), ctx);
  const options: Partial<Record<ContractKind, { id: string; label: string }[]>> = {};
  for (const row of rows) (options[row.kind] ??= []).push({ id: row.contractId, label: contractLabel(row) });
  for (const list of Object.values(options)) list!.sort((a, b) => a.label.localeCompare(b.label));
  return options;
}
