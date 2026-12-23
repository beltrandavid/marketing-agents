import { contractKindLabels, contractKinds } from "@marketing-agents/core";
import {
  countByTenant,
  listContracts,
  listEvents,
  listRuns,
  monthlyCostSummary,
} from "@marketing-agents/db";
import Link from "next/link";
import { contractLabel, tenantOr404 } from "../../../../lib/console-data";
import { db } from "../../../../lib/db";
import { operatorContext, requireOperator } from "../../../../lib/session";
import { setKillSwitchAction } from "./actions";
import { ImportContractForm } from "./import-form";
import { LimitsForm } from "./limits-form";

export default async function TenantPage({ params }: { params: Promise<{ tenantId: string }> }) {
  const operator = await requireOperator();
  const { tenantId } = await params;
  const ctx = operatorContext(operator, tenantId);
  const tenant = await tenantOr404(ctx);
  const [contracts, counts, runs, costs, events] = await Promise.all([
    listContracts(db(), ctx),
    countByTenant(db(), ctx),
    listRuns(db(), ctx, 20),
    monthlyCostSummary(db(), ctx),
    listEvents(db(), ctx, { limit: 25 }),
  ]);
  const monthTotal = costs.reduce((sum, row) => sum + Number(row.totalUsd), 0);

  return (
    <main className="stack">
      <p>
        <Link href="/">← Tenants</Link>
      </p>
      <h1>{tenant.name}</h1>
      <p className="muted">
        {tenant.slug} · {tenant.status} · monthly cap ${Number(tenant.monthlyCostCapUsd).toFixed(2)} · roles stay active for{" "}
        {tenant.freshnessDays} days after a source lists them
      </p>

      <section className="card stack" aria-labelledby="kill-switch">
        <h2 id="kill-switch">Kill switch: {tenant.killSwitch ? "on" : "off"}</h2>
        <p className="muted">
          While it is on, every billable call (model, data vendor, send) for this tenant is refused. Outreach sends
          will also pass through this check once the action gateway ships (PG-04).
        </p>
        {operator.role === "admin" ? (
          <form action={setKillSwitchAction.bind(null, tenant.id, !tenant.killSwitch)}>
            <button type="submit" className={tenant.killSwitch ? "secondary" : undefined}>
              {tenant.killSwitch ? "Release kill switch" : "Engage kill switch"}
            </button>
          </form>
        ) : (
          <p className="muted">Only an admin can change it.</p>
        )}
      </section>

      <section className="card stack" aria-labelledby="limits">
        <h2 id="limits">Limits</h2>
        <p className="muted">
          Billable calls for this tenant stop when the month&apos;s spend reaches the cap. A role is shown as active only
          while a source has listed it within the number of days below; after that it is shown as unknown.
        </p>
        {operator.role === "admin" ? (
          <LimitsForm tenantId={tenant.id} monthlyCostCapUsd={tenant.monthlyCostCapUsd} freshnessDays={tenant.freshnessDays} />
        ) : (
          <p className="muted">Only an admin can change them.</p>
        )}
      </section>

      <section aria-labelledby="contracts">
        <h2 id="contracts">Contracts</h2>
        <div className="grid">
          {contractKinds.map((kind) => {
            const rows = contracts.filter((row) => row.kind === kind);
            return (
              <div className="card" key={kind}>
                <h3>{contractKindLabels[kind]}</h3>
                <ul>
                  {rows.map((row) => (
                    <li key={row.contractId}>
                      <Link href={`/tenants/${tenant.id}/contracts/${row.contractId}`}>{contractLabel(row)}</Link>{" "}
                      <span className="muted">
                        v{row.version} {row.approvedAt ? "· approved" : "· draft"}
                      </span>
                    </li>
                  ))}
                </ul>
                <Link href={`/tenants/${tenant.id}/contracts/new?kind=${kind}`}>New {contractKindLabels[kind].toLowerCase()}</Link>
              </div>
            );
          })}
        </div>
        <details>
          <summary>Import a contract from JSON</summary>
          <ImportContractForm tenantId={tenant.id} />
        </details>
      </section>

      <section aria-labelledby="entities">
        <h2 id="entities">Entity store</h2>
        <p>
          {counts.organizations} organizations · {counts.people} people · {counts.contactPoints} contact points · {counts.leads}{" "}
          leads · {counts.openReviews} awaiting identity review
        </p>
        <p>
          <Link href={`/tenants/${tenant.id}/organizations`}>Organizations and account maps</Link>
        </p>
      </section>

      <section aria-labelledby="runs">
        <h2 id="runs">Runs</h2>
        {runs.length === 0 ? (
          <p className="muted">No runs yet. Discovery and onboarding runs arrive in later slices.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th scope="col">Started</th>
                <th scope="col">Kind</th>
                <th scope="col">Agent</th>
                <th scope="col">Status</th>
                <th scope="col">Cap</th>
                <th scope="col">Results</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id}>
                  <td>{run.startedAt.toISOString().slice(0, 16).replace("T", " ")} UTC</td>
                  <td>{run.kind}</td>
                  <td>{run.agent}</td>
                  <td>
                    {run.status}
                    {run.stopReason ? ` (${run.stopReason})` : ""}
                  </td>
                  <td>${Number(run.costCapUsd).toFixed(2)}</td>
                  <td>{Array.isArray(run.partialResults) ? run.partialResults.length : 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section aria-labelledby="costs">
        <h2 id="costs">Costs this month: ${monthTotal.toFixed(2)}</h2>
        {costs.length === 0 ? (
          <p className="muted">Nothing spent this month.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th scope="col">Agent</th>
                <th scope="col">Category</th>
                <th scope="col">Spent (USD)</th>
              </tr>
            </thead>
            <tbody>
              {costs.map((row) => (
                <tr key={`${row.agent}-${row.category}`}>
                  <td>{row.agent}</td>
                  <td>{row.category}</td>
                  <td>{row.totalUsd}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section aria-labelledby="events">
        <h2 id="events">Recent events</h2>
        <table>
          <thead>
            <tr>
              <th scope="col">When (UTC)</th>
              <th scope="col">Event</th>
              <th scope="col">Actor</th>
              <th scope="col">Subject</th>
            </tr>
          </thead>
          <tbody>
            {events.map((event) => (
              <tr key={event.id}>
                <td>{event.recordedAt.toISOString().slice(0, 19).replace("T", " ")}</td>
                <td>{event.type}</td>
                <td>
                  {event.actorKind}:{event.actorKind === "operator" ? event.actorId.slice(0, 8) : event.actorId}
                </td>
                <td>{event.subjectType ? `${event.subjectType} ${event.subjectId?.slice(0, 8) ?? ""}` : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}
