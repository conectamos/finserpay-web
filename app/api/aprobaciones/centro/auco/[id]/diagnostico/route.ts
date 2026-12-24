import { analystCenterErrorResponse, analystCenterPrivateHeaders, analystCenterQuery, requireAnalystCenterActor } from "@/lib/analyst-center-http";
import { readAucoOperationsDiagnosis } from "@/lib/auco/operations-diagnosis";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { getNominalApprovalWorkspaceSessionUser } from "@/lib/auth";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import { isAdminRole } from "@/lib/roles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  try {
    const actor = await requireAnalystCenterActor();
    analystCenterQuery(request, []);
    const { id } = await params;
    if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) {
      throw new CreditApprovalError("INVALID_REQUEST", "Solicitud inválida.", 400);
    }
    const user=await getNominalApprovalWorkspaceSessionUser();
    if (!user || user.id!==actor.id) throw new CreditApprovalError("UNAUTHORIZED","Vuelve a iniciar sesión.",401);
    const central=isAdminRole(user.rolNombre) && isFinserPayCentralAlly(user.aliadoAccesoCodigo);
    const summary = await readAucoOperationsDiagnosis(Number(id),undefined,central);
    return Response.json(summary, { headers: analystCenterPrivateHeaders });
  } catch (error) {
    return analystCenterErrorResponse(error);
  }
}
