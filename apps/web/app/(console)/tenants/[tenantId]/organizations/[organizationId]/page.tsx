import { decisionRoles, type DecisionRole } from "@marketing-agents/core";
import { AccessRefusedError, accountMap, type AccountMapContact, type AccountMapOrganization } from "@marketing-agents/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import { isUuid, tenantOr404 } from "../../../../../../lib/console-data";
import { db } from "../../../../../../lib/db";
import { operatorContext, requireOperator } from "../../../../../../lib/session";
import { erasePersonAction } from "../../actions";

const words = (value: string) => value.replace(/_/g, " ");

function Contacts({ points }: { points: AccountMapContact[] }) {
  if (points.length === 0) return <span className="muted">No contact points</span>;
  return (
    <details>
      <summary>
        {points.length} contact {points.length === 1 ? "point" : "points"}
      </summary>
      <ul>
        {points.map((point) => (
          <li key={point.id}>
            {point.channel}: {point.value}{" "}
            <span className="muted">
              ({point.deliverability}
              {point.reachable ? "" : ", not reachable"}
              {point.suppressed ? ", suppressed" : ""})
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function OrganizationSection({
  organization,
  tenantId,
  rootId,
  canErase,
}: {
  organization: AccountMapOrganization;
  tenantId: string;
  rootId: string;
  canErase: boolean;
}) {
  const headingId = `organization-${organization.id}`;
  return (
    // Each organization opens and closes with the keyboard; the one asked for starts open.
    <details className="card" open={organization.depth === 0 || organization.people.length > 0}>
      <summary>
        <strong id={headingId}>{organization.name}</strong>{" "}
        <span className="muted">
          {organization.depth === 0 ? "" : "part of the group · "}
          {organization.entityType ?? "no entity type"} · {organization.status} · {organization.people.length}{" "}
          {organization.people.length === 1 ? "person" : "people"}
        </span>
      </summary>
      <div className="stack">
        {organization.address ? <p className="muted">{organization.address}</p> : null}
        <div>
          Shared routes: <Contacts points={organization.contactPoints} />
        </div>
        {organization.people.length === 0 ? (
          <p className="muted">Nobody listed here matches the filter.</p>
        ) : (
          <table aria-labelledby={headingId}>
            <thead>
              <tr>
                <th scope="col">Person</th>
                <th scope="col">Title as found</th>
                <th scope="col">Role</th>
                <th scope="col">Function</th>
                <th scope="col">Seniority</th>
                <th scope="col">Decision role</th>
                <th scope="col">Status</th>
                <th scope="col">Last listed</th>
                <th scope="col">Contact</th>
              </tr>
            </thead>
            <tbody>
              {organization.people.flatMap((person) =>
                person.roles.map((role, index) => (
                  <tr key={role.employmentId}>
                    {index === 0 ? (
                      <th scope="row" rowSpan={person.roles.length} style={{ fontWeight: 600 }}>
                        {person.fullName}
                      </th>
                    ) : null}
                    <td>{role.title}</td>
                    <td>{role.role ?? <span className="muted">not in the taxonomy</span>}</td>
                    <td>{words(role.function)}</td>
                    <td>{words(role.seniority)}</td>
                    <td>{words(role.decisionRole)}</td>
                    <td>{role.status}</td>
                    <td>{role.lastVerifiedAt.toISOString().slice(0, 10)}</td>
                    {index === 0 ? (
                      <td rowSpan={person.roles.length}>
                        <Contacts points={person.contactPoints} />
                        {canErase ? (
                          <details>
                            <summary>Erase {person.fullName}</summary>
                            <form action={erasePersonAction.bind(null, tenantId, rootId, person.personId)} className="stack">
                              <p className="muted">
                                Removes this person, their roles, leads, scores and sources. Their addresses are kept only as
                                opted-out values, so they are not contacted again. This cannot be undone.
                              </p>
                              <label className="inline">
                                <input type="checkbox" name="confirm" required />
                                {person.fullName} asked to be deleted
                              </label>
                              <button type="submit">Erase {person.fullName}</button>
                            </form>
                          </details>
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                )),
              )}
            </tbody>
          </table>
        )}
      </div>
    </details>
  );
}

export default async function AccountMapPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantId: string; organizationId: string }>;
  searchParams: Promise<{ decisionRole?: string; departed?: string; erased?: string; notErased?: string }>;
}) {
  const operator = await requireOperator();
  const { tenantId, organizationId } = await params;
  const query = await searchParams;
  const ctx = operatorContext(operator, tenantId);
  const tenant = await tenantOr404(ctx);
  if (!isUuid(organizationId)) notFound();
  const decisionRole = decisionRoles.includes(query.decisionRole as DecisionRole) ? (query.decisionRole as DecisionRole) : undefined;
  const includeDeparted = query.departed === "1";
  const map = await accountMap(db(), ctx, organizationId, { decisionRole, includeDeparted }).catch((error) => {
    if (error instanceof AccessRefusedError) notFound();
    throw error;
  });
  const root = map[0]!;

  return (
    <main className="stack">
      <p>
        <Link href={`/tenants/${tenant.id}/organizations`}>← Organizations</Link>
      </p>
      <h1>{root.name}</h1>
      <p className="muted">
        Account map: who holds which role here{map.length > 1 ? ` and at the ${map.length - 1} organizations in this group` : ""}. A role
        is active while a source has listed it in the last {tenant.freshnessDays} days.
      </p>
      {query.erased ? <p className="ok">The person was erased.</p> : null}
      {query.notErased ? (
        <p role="alert" className="error">
          Nothing was erased. Tick the box to confirm the deletion request first.
        </p>
      ) : null}
      <form method="get" style={{ display: "flex", gap: 16, alignItems: "end", flexWrap: "wrap" }}>
        <label>
          Decision role
          <select name="decisionRole" defaultValue={decisionRole ?? ""}>
            <option value="">Any</option>
            {decisionRoles.map((role) => (
              <option key={role} value={role}>
                {words(role)}
              </option>
            ))}
          </select>
        </label>
        <label className="inline">
          <input type="checkbox" name="departed" value="1" defaultChecked={includeDeparted} />
          Include departed roles
        </label>
        <button type="submit">Apply filter</button>
      </form>
      {map.map((organization) => (
        <OrganizationSection
          key={organization.id}
          organization={organization}
          tenantId={tenant.id}
          rootId={root.id}
          canErase={operator.role === "admin"}
        />
      ))}
    </main>
  );
}
