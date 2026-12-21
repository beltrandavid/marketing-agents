import { contractKindLabels, describeContractFields, formValuesFromData } from "@marketing-agents/core";
import { AccessRefusedError, getContract } from "@marketing-agents/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import { contractLabel, isUuid, referenceOptions, tenantOr404 } from "../../../../../../lib/console-data";
import { db } from "../../../../../../lib/db";
import { operatorContext, requireOperator } from "../../../../../../lib/session";
import { approveContractAction } from "../../actions";
import { ContractForm } from "../../contract-form";

export default async function ContractPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantId: string; contractId: string }>;
  searchParams: Promise<{ notApproved?: string }>;
}) {
  const { notApproved } = await searchParams;
  const operator = await requireOperator();
  const { tenantId, contractId } = await params;
  const ctx = operatorContext(operator, tenantId);
  const tenant = await tenantOr404(ctx);
  if (!isUuid(contractId)) notFound();
  const contract = await getContract(db(), ctx, contractId).catch((error) => {
    if (error instanceof AccessRefusedError) notFound();
    throw error;
  });
  const data = contract.data as Record<string, unknown>;

  return (
    <main className="stack" style={{ maxWidth: 720 }}>
      <p>
        <Link href={`/tenants/${tenant.id}`}>← {tenant.name}</Link>
      </p>
      <h1>{contractLabel(contract)}</h1>
      <p className="muted">
        {contractKindLabels[contract.kind]} · version {contract.version} ·{" "}
        {contract.approvedAt
          ? `approved ${contract.approvedAt.toISOString().slice(0, 16).replace("T", " ")} UTC`
          : "draft, not approved"}
      </p>
      {notApproved && /^\d+$/.test(notApproved) && Number(notApproved) !== contract.version ? (
        <p role="alert" className="error">
          Version {notApproved} was not approved because someone saved version {contract.version} first. Review this
          version, then approve it.
        </p>
      ) : null}
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        {contract.approvedAt ? null : (
          <form action={approveContractAction.bind(null, tenant.id, contract.contractId, contract.version)}>
            <button type="submit">Approve version {contract.version}</button>
          </form>
        )}
        {/* Export the version shown, not whatever is latest when the link is clicked. */}
        <a href={`/api/tenants/${tenant.id}/contracts/${contract.contractId}/export?version=${contract.version}`}>
          Export version {contract.version} as JSON
        </a>
      </div>
      <h2>Edit</h2>
      <p className="muted">Saving creates a new version, which needs approval again.</p>
      <ContractForm
        tenantId={tenant.id}
        kind={contract.kind}
        contractId={contract.contractId}
        version={contract.version}
        fields={describeContractFields(contract.kind)}
        initialValues={formValuesFromData(contract.kind, data)}
        references={await referenceOptions(ctx)}
      />
    </main>
  );
}
