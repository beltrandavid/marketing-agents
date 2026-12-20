import { AccessRefusedError, TenantRequiredError, exportContract } from "@marketing-agents/db";
import { db } from "../../../../../../../lib/db";
import { operatorContext, operatorOrUnauthorized } from "../../../../../../../lib/session";

/** Download one contract version as canonical JSON. `?version=` picks an older version. */
export async function GET(request: Request, { params }: { params: Promise<{ tenantId: string; contractId: string }> }) {
  const operator = await operatorOrUnauthorized(request);
  if (operator instanceof Response) return operator;
  const { tenantId, contractId } = await params;
  const versionParam = new URL(request.url).searchParams.get("version");
  const version = versionParam ? Number(versionParam) : undefined;
  if (version !== undefined && !Number.isInteger(version)) return Response.json({ error: "bad version" }, { status: 400 });
  try {
    const json = await exportContract(db(), operatorContext(operator, tenantId), contractId, version);
    return new Response(json, {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="contract-${contractId}.json"`,
      },
    });
  } catch (error) {
    if (error instanceof AccessRefusedError || error instanceof TenantRequiredError) return Response.json({ error: "not found" }, { status: 404 });
    throw error;
  }
}
