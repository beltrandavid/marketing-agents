import { AccessRefusedError, TenantRequiredError, exportContract, getTenant } from "@marketing-agents/db";
import { isUuid } from "../../../../../../../lib/console-data";
import { db } from "../../../../../../../lib/db";
import { operatorContext, operatorOrUnauthorized } from "../../../../../../../lib/session";

const MAX_VERSION = 2_147_483_647;
const notFound = () => Response.json({ error: "not found" }, { status: 404 });

/** Download one contract version as canonical JSON. `?version=` picks an older version. */
export async function GET(request: Request, { params }: { params: Promise<{ tenantId: string; contractId: string }> }) {
  const operator = await operatorOrUnauthorized(request);
  if (operator instanceof Response) return operator;
  const { tenantId, contractId } = await params;
  const versionParam = new URL(request.url).searchParams.get("version");
  const version = versionParam === null ? undefined : Number(versionParam);
  if (version !== undefined && !(Number.isInteger(version) && version >= 1 && version <= MAX_VERSION)) {
    return Response.json({ error: "bad version" }, { status: 400 });
  }
  if (!isUuid(tenantId) || !isUuid(contractId)) return notFound();
  try {
    const ctx = operatorContext(operator, tenantId);
    if (!(await getTenant(db(), ctx))) return notFound();
    const json = await exportContract(db(), ctx, contractId, version);
    return new Response(json, {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="contract-${contractId}.json"`,
      },
    });
  } catch (error) {
    if (error instanceof AccessRefusedError || error instanceof TenantRequiredError) return notFound();
    throw error;
  }
}
