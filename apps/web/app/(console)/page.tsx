import { listTenants, listToolStops } from "@marketing-agents/db";
import Link from "next/link";
import { db } from "../../lib/db";
import { requireOperator } from "../../lib/session";
import { clearToolStopAction } from "./actions";
import { CreateTenantForm } from "./create-tenant-form";

export default async function TenantsPage() {
  const operator = await requireOperator();
  const [tenants, stops] = await Promise.all([listTenants(db()), listToolStops(db())]);
  return (
    <main className="stack">
      {stops.length > 0 ? (
        <section className="card stack" aria-labelledby="stopped-tools">
          <h2 id="stopped-tools">Stopped tools</h2>
          <p className="muted">
            A call to each of these cost more than the tool&apos;s stated maximum, so no tenant can call it. Correct the
            tool&apos;s maximum cost before letting it run again.
          </p>
          <ul>
            {stops.map((stop) => (
              <li key={stop.id}>
                <strong>{stop.tool}</strong> stopped {stop.openedAt.toISOString().slice(0, 16).replace("T", " ")} UTC ({stop.reason}){" "}
                {operator.role === "admin" ? (
                  <form action={clearToolStopAction.bind(null, stop.tool, stop.id)} style={{ display: "inline" }}>
                    <button type="submit" className="secondary">
                      Let {stop.tool} run again
                    </button>
                  </form>
                ) : (
                  <span className="muted">Only an admin can let it run again.</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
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
                <td>${Number(tenant.monthlyCostCapUsd).toFixed(2)}</td>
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
