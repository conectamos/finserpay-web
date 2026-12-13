import { isSameApprovalOrigin } from "@/lib/credit-approval-http";
import { CREDIT_WARRANTY_ALERT_LIMIT, isWarrantyCaseId } from "@/lib/credit-warranty";
import { getCreditWarrantyAccess } from "@/lib/credit-warranty-access";
import { listCreditWarrantyAlerts, markCreditWarrantyAlerts } from "@/lib/credit-warranty-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function errorResponse(error: string, status: number) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function GET() {
  try {
    const access = await getCreditWarrantyAccess();
    if (access.status !== 200) return errorResponse(access.error, access.status);
    const summary = await listCreditWarrantyAlerts(access.scope, access.actorKey);
    return Response.json(summary, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return errorResponse("No se pudieron consultar las alertas de garantía.", 500);
  }
}

export async function PATCH(request: Request) {
  if (!isSameApprovalOrigin(request)) return errorResponse("Origen no permitido.", 403);
  try {
    const access = await getCreditWarrantyAccess();
    if (access.status !== 200) return errorResponse(access.error, access.status);
    const body = await request.json().catch(() => null);
    if (body?.actorKey !== access.actorKey) return errorResponse("Cambió el perfil de notificaciones.", 403);
    const ids: unknown = body.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > CREDIT_WARRANTY_ALERT_LIMIT || !ids.every(isWarrantyCaseId)) {
      return errorResponse("Identificadores de notificaciones inválidos.", 400);
    }
    const marked = await markCreditWarrantyAlerts(access.scope, access.actorKey, [...new Set(ids)]);
    return Response.json({ marked });
  } catch {
    return errorResponse("No se pudieron marcar las alertas como leídas.", 500);
  }
}
