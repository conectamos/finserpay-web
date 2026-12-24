import { analystCenterErrorResponse, analystCenterPrivateHeaders, analystCenterQuery, requireAnalystCenterActor } from "@/lib/analyst-center-http";
import { readAucoOperationsHistory } from "@/lib/auco/operations-history";
import { CreditApprovalError } from "@/lib/credit-approval-errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  try {
    await requireAnalystCenterActor();
    analystCenterQuery(request, []);
    const { id } = await params;
    if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) {
      throw new CreditApprovalError("INVALID_REQUEST", "Solicitud inválida.", 400);
    }
    return Response.json(await readAucoOperationsHistory(Number(id)), { headers: analystCenterPrivateHeaders });
  } catch (error) {
    return analystCenterErrorResponse(error);
  }
}
