import {
  contractKindLabels,
  describeContractFields,
  entityTypeRegistry,
  formValuesFromData,
  LayerError,
  resolveTenantType,
  type EntitySchema,
  type FieldChoices,
  type ResolvedEntityType,
} from "@marketing-agents/core";
import { AccessRefusedError, getContract, previewEntitySchema, type EntitySchemaPreview } from "@marketing-agents/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import { contractLabel, isUuid, referenceOptions, tenantOr404 } from "../../../../../../lib/console-data";
import { db } from "../../../../../../lib/db";
import { operatorContext, requireOperator } from "../../../../../../lib/session";
import { approveContractAction } from "../../actions";
import { ContractForm } from "../../contract-form";

/** The industry type a tenant layer builds on, and the type it resolves to. Null when a stored pin no longer resolves. */
function resolveLayer(data: EntitySchema): { industry: ResolvedEntityType; resolved: ResolvedEntityType } | null {
  try {
    return { industry: entityTypeRegistry.resolve(data.entityType, data.industryVersion), resolved: resolveTenantType(entityTypeRegistry, data) };
  } catch (error) {
    if (error instanceof LayerError) return null;
    throw error;
  }
}

function EntityTypePanel({ data, layer }: { data: EntitySchema; layer: NonNullable<ReturnType<typeof resolveLayer>> }) {
  const { resolved } = layer;
  return (
    <section className="card stack" aria-labelledby="resolved-type" style={{ overflowX: "auto" }}>
      <h2 id="resolved-type">What this version resolves to</h2>
      <p className="muted">
        {resolved.label} ({data.entityType}), built from {resolved.lineage.join(", then ")}, then this tenant&apos;s changes. Published
        versions of {data.entityType}: {entityTypeRegistry.versions(data.entityType).join(", ")}.
      </p>
      <table>
        <caption style={{ textAlign: "left", fontWeight: 600 }}>Fields</caption>
        <thead>
          <tr>
            <th scope="col">Key</th>
            <th scope="col">Label</th>
            <th scope="col">Type</th>
            <th scope="col">Required</th>
            <th scope="col">Needs a source</th>
            <th scope="col">Comes from</th>
          </tr>
        </thead>
        <tbody>
          {resolved.fields.map((field) => (
            <tr key={field.key}>
              <td>{field.key}</td>
              <td>{field.label}</td>
              <td>
                {field.type}
                {field.values ? `: ${field.values.join(", ")}` : ""}
              </td>
              <td>{field.required ? "yes" : "no"}</td>
              <td>{field.evidenceRequired ? "yes" : "no"}</td>
              <td>{field.definedBy}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {resolved.roles.length > 0 ? (
        <table>
          <caption style={{ textAlign: "left", fontWeight: 600 }}>Roles an audience can target</caption>
          <thead>
            <tr>
              <th scope="col">Role</th>
              <th scope="col">Also written as</th>
              <th scope="col">Function</th>
              <th scope="col">Seniority</th>
              <th scope="col">Decision role</th>
            </tr>
          </thead>
          <tbody>
            {resolved.roles.map((role) => (
              <tr key={role.name}>
                <td>{role.name}</td>
                <td>{role.titles.join(", ")}</td>
                <td>{role.function.replace(/_/g, " ")}</td>
                <td>{role.seniority.replace(/_/g, " ")}</td>
                <td>{role.decisionRole.replace(/_/g, " ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}

function UpgradePreview({ preview }: { preview: EntitySchemaPreview }) {
  const blocked = preview.blockingAudiences.length > 0;
  return (
    <section className="card stack" aria-labelledby="upgrade-preview" style={{ overflowX: "auto" }}>
      <h2 id="upgrade-preview">What approving version {preview.version} changes</h2>
      <p>
        {preview.from
          ? `Replaces version ${preview.from.version}. The industry version ${
              preview.from.industryVersion === preview.to.industryVersion
                ? `stays at ${preview.to.industryVersion}`
                : `moves from ${preview.from.industryVersion} to ${preview.to.industryVersion}`
            }.`
          : `Makes ${preview.entityType} available to this tenant at industry version ${preview.to.industryVersion}.`}{" "}
        Until it is approved, records are checked against {preview.from ? `version ${preview.from.version}` : "no type"}.
      </p>
      <ul>
        <li>Fields added: {preview.addedFields.length ? preview.addedFields.join(", ") : "none"}</li>
        <li>Fields removed: {preview.removedFields.length ? preview.removedFields.join(", ") : "none"}</li>
      </ul>
      {blocked ? (
        <div role="alert" className="stack">
          <p className="error">This version cannot be approved: it removes a role that an audience targets.</p>
          <ul>
            {preview.blockingAudiences.map((audience) => (
              <li key={`${audience.contractId}-${audience.version}`}>
                {audience.name} (version {audience.version}) targets {audience.missingRoles.join(", ")}. Edit and approve that
                audience first, or keep the role.
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {preview.failing.total > 0 ? (
        <>
          <p>
            <strong>
              {preview.failing.total} stored {preview.failing.total === 1 ? "record does" : "records do"} not fit this version.
            </strong>{" "}
            They are kept as they are and can be filled in later; new records must fit.
            {preview.failing.total > preview.failing.records.length ? ` The first ${preview.failing.records.length} are listed.` : ""}
          </p>
          <table>
            <thead>
              <tr>
                <th scope="col">Record</th>
                <th scope="col">What does not fit</th>
              </tr>
            </thead>
            <tbody>
              {preview.failing.records.map((record) => (
                <tr key={record.id}>
                  <td>
                    {record.name} <span className="muted">({record.entity})</span>
                  </td>
                  <td>{record.errors.map((error) => `${error.path.replace(/^attributes\./, "")}: ${error.message}`).join("; ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : (
        <p className="muted">Every stored record of this type fits this version.</p>
      )}
    </section>
  );
}

export default async function ContractPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantId: string; contractId: string }>;
  searchParams: Promise<{ notApproved?: string; refused?: string }>;
}) {
  const { notApproved, refused } = await searchParams;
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
  const layer = contract.kind === "entity_schema" ? resolveLayer(data as EntitySchema) : null;
  // An unapproved entity type shows what approving it would change, computed from the records stored now.
  const preview =
    contract.kind === "entity_schema" && layer && !contract.approvedAt ? await previewEntitySchema(db(), ctx, contract.contractId, contract.version) : null;
  // Fields are offered as checkboxes, so hiding or requiring one needs no typing. Only an inherited field can be
  // hidden; any field can be required, including one this tenant added. A stored choice is always offered, so
  // saving the form never drops it unseen.
  const keys = (type: ResolvedEntityType) => type.fields.map((field) => field.key);
  const stored = (name: "hideFields" | "requireFields") => (Array.isArray(data[name]) ? (data[name] as string[]) : []);
  const choices: FieldChoices = layer
    ? {
        hideFields: [...new Set([...keys(layer.industry), ...stored("hideFields")])],
        requireFields: [...new Set([...keys(layer.industry), ...keys(layer.resolved), ...stored("requireFields")])],
      }
    : {};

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
      {refused && notApproved === String(contract.version) && !contract.approvedAt ? (
        <p role="alert" className="error">
          Version {contract.version} was not approved. The reasons are listed below; if the number of records that do not fit
          changed, read the list again and approve.
        </p>
      ) : null}
      {contract.kind === "entity_schema" && !layer ? (
        <p role="alert" className="error">
          This version pins an industry version that is not published, so it cannot be used. Save a new version with a
          published one.
        </p>
      ) : null}
      {notApproved && /^\d+$/.test(notApproved) && Number(notApproved) !== contract.version ? (
        <p role="alert" className="error">
          Version {notApproved} was not approved because someone saved version {contract.version} first. Review this
          version, then approve it.
        </p>
      ) : null}
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        {contract.approvedAt || (contract.kind === "entity_schema" && (!preview || preview.blockingAudiences.length > 0)) ? null : (
          <form action={approveContractAction.bind(null, tenant.id, contract.contractId, contract.version, preview?.failing.total ?? 0)}>
            <button type="submit">
              Approve version {contract.version}
              {preview && preview.failing.total > 0 ? `, knowing ${preview.failing.total} stored records do not fit` : ""}
            </button>
          </form>
        )}
        {/* Export the version shown, not whatever is latest when the link is clicked. */}
        <a href={`/api/tenants/${tenant.id}/contracts/${contract.contractId}/export?version=${contract.version}`}>
          Export version {contract.version} as JSON
        </a>
      </div>
      {preview ? <UpgradePreview preview={preview} /> : null}
      {layer ? <EntityTypePanel data={data as EntitySchema} layer={layer} /> : null}
      <h2>Edit</h2>
      <p className="muted">Saving creates a new version, which needs approval again.</p>
      <ContractForm
        tenantId={tenant.id}
        kind={contract.kind}
        contractId={contract.contractId}
        version={contract.version}
        fields={describeContractFields(contract.kind, choices)}
        initialValues={formValuesFromData(contract.kind, data, choices)}
        references={await referenceOptions(ctx)}
      />
    </main>
  );
}
