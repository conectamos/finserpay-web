import { analystCenterErrorResponse, analystCenterPrivateHeaders, analystCenterQuery, requireAnalystCenterActor } from "@/lib/analyst-center-http";
import { readAucoOperationsDiagnosis } from "@/lib/auco/operations-diagnosis";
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
    const summary = await readAucoOperationsDiagnosis(Number(id));
    return Response.json(summary, { headers: analystCenterPrivateHeaders });
  } catch (error) {
    return analystCenterErrorResponse(error);
  }
}
