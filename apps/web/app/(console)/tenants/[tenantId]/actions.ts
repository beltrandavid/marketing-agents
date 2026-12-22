"use server";

import { contractKinds, type ContractKind, type FieldError, type FormValues, dataFromFormValues } from "@marketing-agents/core";
import {
  AccessRefusedError,
  approveContract,
  importContract,
  saveContract,
  setKillSwitch,
  TenantRequiredError,
  ValidationError,
  VersionConflictError,
} from "@marketing-agents/db";
import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { db } from "../../../../lib/db";
import { assertCanChangeKillSwitch } from "../../../../lib/roles";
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
  if (!contractKinds.includes(target.kind)) notFound();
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

export async function approveContractAction(tenantId: string, contractId: string, version: number): Promise<void> {
  const operator = await requireOperator();
  try {
    await approveContract(db(), operatorContext(operator, tenantId), contractId, version);
  } catch (error) {
    if (!(error instanceof VersionConflictError)) handleRefusal(error);
    // Someone saved a newer version meanwhile: show the latest and say why nothing was approved.
    revalidatePath(`/tenants/${tenantId}/contracts/${contractId}`);
    redirect(`/tenants/${tenantId}/contracts/${contractId}?notApproved=${version}`);
  }
  revalidatePath(`/tenants/${tenantId}/contracts/${contractId}`);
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
  try {
    await setKillSwitch(db(), operatorContext(operator, tenantId), on);
  } catch (error) {
    handleRefusal(error);
  }
  revalidatePath(`/tenants/${tenantId}`);
}
