import { listTenants } from "@marketing-agents/db";
import Link from "next/link";
import { db } from "../../lib/db";
import { requireOperator } from "../../lib/session";
import { CreateTenantForm } from "./create-tenant-form";

export default async function TenantsPage() {
  await requireOperator();
  const tenants = await listTenants(db());
  return (
    <main className="stack">
      <h1>Tenants</h1>
      {tenants.length === 0 ? (
        <p className="muted">No tenants yet. Create the first one below.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Slug</th>
              <th scope="col">Status</th>
              <th scope="col">Monthly cap</th>
            </tr>
          </thead>
          <tbody>
            {tenants.map((tenant) => (
              <tr key={tenant.id}>
                <td>
                  <Link href={`/tenants/${tenant.id}`}>{tenant.name}</Link>
                </td>
                <td>{tenant.slug}</td>
                <td>
                  {tenant.status}
                  {tenant.killSwitch ? <span className="badge"> kill switch on</span> : null}
                </td>
                <td>{tenant.monthlyCostCapUsd ? `$${Number(tenant.monthlyCostCapUsd).toFixed(2)}` : "none"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h2>New tenant</h2>
      <CreateTenantForm />
    </main>
  );
}
