import { tenantContext, type TenantContext } from "@marketing-agents/db";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "./auth";

/**
 * The authoritative session check. The proxy only does a fast cookie check; every page, server
 * action, and route handler that reads or writes data calls one of these first.
 */

export interface Operator {
  id: string;
  name: string;
  email: string;
  role: "operator" | "admin";
}

export async function operatorFromHeaders(requestHeaders: Headers): Promise<Operator | null> {
  const session = await auth().api.getSession({ headers: requestHeaders });
  if (!session) return null;
  const user = session.user as typeof session.user & { role?: string };
  return { id: user.id, name: user.name, email: user.email, role: user.role === "admin" ? "admin" : "operator" };
}

/** For pages and server actions: the signed-in operator, or a redirect to sign-in. */
export async function requireOperator(): Promise<Operator> {
  const operator = await operatorFromHeaders(await headers());
  if (!operator) redirect("/sign-in");
  return operator;
}

/** For route handlers: the signed-in operator, or a 401 response that carries no data. */
export async function operatorOrUnauthorized(request: Request): Promise<Operator | Response> {
  const operator = await operatorFromHeaders(request.headers);
  return operator ?? Response.json({ error: "unauthorized" }, { status: 401 });
}

export function operatorContext(operator: Operator, tenantId: string): TenantContext {
  return tenantContext(tenantId, { kind: "operator", id: operator.id });
}
