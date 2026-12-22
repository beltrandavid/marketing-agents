import { contractKindLabels, contractKinds, describeContractFields, type ContractKind } from "@marketing-agents/core";
import Link from "next/link";
import { notFound } from "next/navigation";
import { referenceOptions, tenantOr404 } from "../../../../../../lib/console-data";
import { operatorContext, requireOperator } from "../../../../../../lib/session";
import { ContractForm } from "../../contract-form";

export default async function NewContractPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantId: string }>;
  searchParams: Promise<{ kind?: string }>;
}) {
  const operator = await requireOperator();
  const { tenantId } = await params;
  const { kind } = await searchParams;
  if (!contractKinds.includes(kind as ContractKind)) notFound();
  const contractKind = kind as ContractKind;
  const ctx = operatorContext(operator, tenantId);
  const tenant = await tenantOr404(ctx);
  return (
    <main className="stack" style={{ maxWidth: 720 }}>
      <p>
        <Link href={`/tenants/${tenant.id}`}>← {tenant.name}</Link>
      </p>
      <h1>New {contractKindLabels[contractKind].toLowerCase()}</h1>
      <ContractForm
        tenantId={tenant.id}
        kind={contractKind}
        fields={describeContractFields(contractKind)}
        initialValues={{}}
        references={await referenceOptions(ctx)}
      />
    </main>
  );
}
