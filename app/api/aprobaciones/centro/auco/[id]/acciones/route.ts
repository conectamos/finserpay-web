import { isFinserPayCentralAlly } from "@/lib/aliados";
import { analystCenterErrorResponse, analystCenterPrivateHeaders, requireAnalystCenterActor } from "@/lib/analyst-center-http";
import { getNominalApprovalWorkspaceSessionUser } from "@/lib/auth";
import { origin } from "@/lib/auco/config";
import { previewAucoOperations } from "@/lib/auco/operations-preview";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { isAdminRole, isApprovalAnalystRole } from "@/lib/roles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, {params}: {params:Promise<{id:string}>}) {
  try {
    const actor=await requireAnalystCenterActor();
    const user=await getNominalApprovalWorkspaceSessionUser();
    if (!user || user.id!==actor.id) throw new CreditApprovalError("UNAUTHORIZED","Vuelve a iniciar sesión.",401);
    const source=request.headers.get("origin");
    if ((source && source!==origin) || ![null,"same-origin"].includes(request.headers.get("sec-fetch-site"))) {
      throw new CreditApprovalError("INVALID_ORIGIN","Origen no permitido.",403);
    }
    const url=new URL(request.url);
    const {id}=await params;
    if (url.search || url.hash || url.href.endsWith("?") || !/^[1-9]\d{0,9}$/.test(id) || Number(id)>2147483647) {
      throw new CreditApprovalError("INVALID_REQUEST","Solicitud inválida.",400);
    }
    const centralAlly=isFinserPayCentralAlly(user.aliadoAccesoCodigo);
    const central=centralAlly && isAdminRole(user.rolNombre);
    const nominalReview=central || (centralAlly && isApprovalAnalystRole(user.rolNombre));
    const signal=AbortSignal.any([request.signal,AbortSignal.timeout(40000)]);
    const result=await previewAucoOperations(Number(id),{id:actor.id,central,nominalReview},signal);
    return Response.json(result,{headers:analystCenterPrivateHeaders,status:result?200:409});
  } catch (error) {
    return analystCenterErrorResponse(error);
  }
}
