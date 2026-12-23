"use server";

import { contractKinds, type ContractKind, type FieldError, type FormValues, dataFromFormValues } from "@marketing-agents/core";
import {
  AccessRefusedError,
  approveContract,
  erasePerson,
  importContract,
  saveContract,
  setKillSwitch,
  setTenantLimits,
  TenantRequiredError,
  ValidationError,
  VersionConflictError,
} from "@marketing-agents/db";
import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { isUuid } from "../../../../lib/console-data";
import { db } from "../../../../lib/db";
import { assertCanChangeKillSwitch, assertCanChangeLimits, assertCanErasePerson } from "../../../../lib/roles";
import { operatorContext, requireOperator } from "../../../../lib/session";

export interface ContractFormState {
  errors?: FieldError[];
  formError?: string;
  values?: FormValues;
  saved?: number;
  /** Changes on every result, so the form remounts showing the submitted values instead of React's reset. */
  attempt?: number;
}

function readValues(formData: FormData): FormValues {
  const values: FormValues = {};
  for (const [key, value] of formData.entries()) {
    if (typeof value !== "string" || key.startsWith("$")) continue;
    const existing = values[key];
    values[key] = existing === undefined ? value : Array.isArray(existing) ? [...existing, value] : [existing, value];
  }
  return values;
}

function handleRefusal(error: unknown): never {
  if (error instanceof AccessRefusedError || error instanceof TenantRequiredError) notFound();
  throw error;
}

export async function saveContractAction(
  target: { tenantId: string; kind: ContractKind; contractId?: string; expectedVersion?: number },
  _state: ContractFormState,
  formData: FormData,
): Promise<ContractFormState> {
  const operator = await requireOperator();
  // Bound arguments come back from the browser, so they are checked like any other input. An edit must
  // say which version it was based on, or a stale form would overwrite a newer version unnoticed.
  if (!contractKinds.includes(target.kind) || !isUuid(target.tenantId)) notFound();
  if (target.contractId !== undefined && (!isUuid(target.contractId) || !Number.isInteger(target.expectedVersion))) notFound();
  const values = readValues(formData);
  const { data, errors } = dataFromFormValues(target.kind, values);
  if (errors.length > 0) return { errors, values, attempt: Date.now() };
  let saved;
  try {
    saved = await saveContract(db(), operatorContext(operator, target.tenantId), {
      kind: target.kind,
      contractId: target.contractId,
      expectedVersion: target.expectedVersion,
      data,
    });
  } catch (error) {
    if (error instanceof ValidationError) return { errors: error.fieldErrors, values, attempt: Date.now() };
    if (error instanceof VersionConflictError) return { formError: error.message, values, attempt: Date.now() };
    handleRefusal(error);
  }
  revalidatePath(`/tenants/${target.tenantId}`);
  if (!target.contractId) redirect(`/tenants/${target.tenantId}/contracts/${saved.contractId}`);
  revalidatePath(`/tenants/${target.tenantId}/contracts/${saved.contractId}`);
  return { saved: saved.version, attempt: Date.now() };
}

/**
 * Approve one version. For an entity type, `acknowledgedFailing` is the number of stored records the
 * preview showed as not fitting; the approval is refused if more would fail now.
 */
export async function approveContractAction(tenantId: string, contractId: string, version: number, acknowledgedFailing: number): Promise<void> {
  const operator = await requireOperator();
  if (!isUuid(tenantId) || !isUuid(contractId) || !Number.isInteger(version) || !Number.isInteger(acknowledgedFailing)) notFound();
  const page = `/tenants/${tenantId}/contracts/${contractId}`;
  try {
    await approveContract(db(), operatorContext(operator, tenantId), contractId, version, { acknowledgedFailing });
  } catch (error) {
    if (!(error instanceof VersionConflictError) && !(error instanceof ValidationError)) handleRefusal(error);
    // A newer version was saved meanwhile, or the entity type's rules refuse it: show the page again and say why.
    revalidatePath(page);
    redirect(`${page}?notApproved=${version}${error instanceof ValidationError ? "&refused=1" : ""}`);
  }
  revalidatePath(page);
  revalidatePath(`/tenants/${tenantId}`);
}

export interface ImportState {
  errors?: FieldError[];
  formError?: string;
  /** The pasted JSON, returned on failure so the form can show it again. */
  json?: string;
  attempt?: number;
}

export async function importContractAction(tenantId: string, _state: ImportState, formData: FormData): Promise<ImportState> {
  const operator = await requireOperator();
  const file = formData.get("file");
  const text = file instanceof File && file.size > 0 ? await file.text() : String(formData.get("json") ?? "");
  if (!text.trim()) return { formError: "Choose a file or paste exported JSON." };
  if (text.length > 1_000_000) return { formError: "That file is too large for a contract." };
  let imported;
  try {
    imported = await importContract(db(), operatorContext(operator, tenantId), text);
  } catch (error) {
    // Keep pasted JSON so the operator can correct it in place; the key makes React re-mount the form with it.
    const kept = file instanceof File && file.size > 0 ? undefined : text;
    if (error instanceof ValidationError) return { errors: error.fieldErrors, json: kept, attempt: Date.now() };
    if (error instanceof VersionConflictError) return { formError: error.message, json: kept, attempt: Date.now() };
    handleRefusal(error);
  }
  redirect(`/tenants/${tenantId}/contracts/${imported.contractId}`);
}

/** Admins only. Engaging the kill switch is recorded as an event. */
export async function setKillSwitchAction(tenantId: string, on: boolean): Promise<void> {
  const operator = await requireOperator();
  assertCanChangeKillSwitch(operator);
  if (!isUuid(tenantId) || typeof on !== "boolean") notFound();
  try {
    await setKillSwitch(db(), operatorContext(operator, tenantId), on);
  } catch (error) {
    handleRefusal(error);
  }
  revalidatePath(`/tenants/${tenantId}`);
}

export interface LimitsState {
  errors?: FieldError[];
  values?: { monthlyCostCapUsd: string; freshnessDays: string };
  saved?: boolean;
  attempt?: number;
}

/** Admins only. Changes the tenant's monthly cost cap and how long one source listing keeps a role active. */
export async function setTenantLimitsAction(tenantId: string, _state: LimitsState, formData: FormData): Promise<LimitsState> {
  const operator = await requireOperator();
  assertCanChangeLimits(operator);
  if (!isUuid(tenantId)) notFound();
  const values = {
    monthlyCostCapUsd: String(formData.get("monthlyCostCapUsd") ?? "").trim(),
    freshnessDays: String(formData.get("freshnessDays") ?? "").trim(),
  };
  const errors: FieldError[] = [];
  if (!/^\d+(\.\d+)?$/.test(values.monthlyCostCapUsd)) errors.push({ path: "monthlyCostCapUsd", message: "Enter an amount in dollars" });
  if (!/^\d+$/.test(values.freshnessDays)) errors.push({ path: "freshnessDays", message: "Enter a whole number of days" });
  if (errors.length > 0) return { errors, values, attempt: Date.now() };
  try {
    await setTenantLimits(db(), operatorContext(operator, tenantId), {
      monthlyCostCapUsd: Number(values.monthlyCostCapUsd),
      freshnessDays: Number(values.freshnessDays),
    });
  } catch (error) {
    if (error instanceof ValidationError) return { errors: error.fieldErrors, values, attempt: Date.now() };
    handleRefusal(error);
  }
  revalidatePath(`/tenants/${tenantId}`);
  return { saved: true, attempt: Date.now() };
}

/**
 * Admins only. Honors a person's deletion request: it cannot be undone, so the form must carry the
 * operator's confirmation that a request was received.
 */
export async function erasePersonAction(tenantId: string, organizationId: string, personId: string, formData: FormData): Promise<void> {
  const operator = await requireOperator();
  assertCanErasePerson(operator);
  if (!isUuid(tenantId) || !isUuid(organizationId) || !isUuid(personId)) notFound();
  const page = `/tenants/${tenantId}/organizations/${organizationId}`;
  if (formData.get("confirm") !== "on") redirect(`${page}?notErased=1`);
  try {
    await erasePerson(db(), operatorContext(operator, tenantId), personId);
  } catch (error) {
    // Already erased by someone else: the page simply no longer lists them.
    if (!(error instanceof VersionConflictError)) handleRefusal(error);
  }
  revalidatePath(page);
  redirect(`${page}?erased=1`);
}
