import { listOrganizations } from "@marketing-agents/db";
import Link from "next/link";
import { tenantOr404 } from "../../../../../lib/console-data";
import { db } from "../../../../../lib/db";
import { operatorContext, requireOperator } from "../../../../../lib/session";

const LIMIT = 500;

export default async function OrganizationsPage({ params }: { params: Promise<{ tenantId: string }> }) {
  const operator = await requireOperator();
  const { tenantId } = await params;
  const ctx = operatorContext(operator, tenantId);
  const tenant = await tenantOr404(ctx);
  const organizations = await listOrganizations(db(), ctx, LIMIT);
  return (
    <main className="stack">
      <p>
        <Link href={`/tenants/${tenant.id}`}>← {tenant.name}</Link>
      </p>
      <h1>Organizations</h1>
      {organizations.length === 0 ? (
        <p className="muted">No organizations yet. Discovery runs add them.</p>
      ) : (
        <>
          <p className="muted">
            Open an organization to see who holds which role there. A group&apos;s map includes the organizations it is
            parent of.{organizations.length === LIMIT ? ` Showing the first ${LIMIT}.` : ""}
          </p>
          <table>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Entity type</th>
                <th scope="col">Status</th>
                <th scope="col">Address</th>
              </tr>
            </thead>
            <tbody>
              {organizations.map((organization) => (
                <tr key={organization.id}>
                  <td>
                    <Link href={`/tenants/${tenant.id}/organizations/${organization.id}`}>{organization.name}</Link>
                  </td>
                  <td>{organization.entityType ?? <span className="muted">none</span>}</td>
                  <td>{organization.status}</td>
                  <td>{organization.address ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </main>
  );
}
