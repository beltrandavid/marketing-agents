import { listTenants } from "@marketing-agents/db";
import { db } from "../../../lib/db";
import { operatorOrUnauthorized } from "../../../lib/session";

/** Tenants for the signed-in operator's agency. */
export async function GET(request: Request) {
  const operator = await operatorOrUnauthorized(request);
  if (operator instanceof Response) return operator;
  const tenants = await listTenants(db());
  return Response.json({ tenants: tenants.map(({ id, slug, name, status, killSwitch }) => ({ id, slug, name, status, killSwitch })) });
}
