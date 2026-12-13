import { isSameApprovalOrigin } from "@/lib/credit-approval-http";
import { parseNumericRouteId } from "@/lib/credit-route-lookup";
import { CREDIT_WARRANTY_NOTE_MAX_LENGTH, dayInColombia, isWarrantyCaseId, parseWarrantyDay } from "@/lib/credit-warranty";
import { getCreditWarrantyAccess } from "@/lib/credit-warranty-access";
import { closeCreditWarranty, getCreditWarranty, openCreditWarranty } from "@/lib/credit-warranty-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

function errorResponse(error: string, status: number) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function GET(_request: Request, { params }: Context) {
  try {
    const access = await getCreditWarrantyAccess();
    if (access.status !== 200) return errorResponse(access.error, access.status);
    const id = parseNumericRouteId((await params).id);
    if (!id) return errorResponse("Crédito inválido.", 400);
    const result = await getCreditWarranty(id, access.scope);
    if (!result) return errorResponse("Crédito no encontrado.", 404);
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return errorResponse("No se pudo consultar la garantía.", 500);
  }
}

export async function POST(request: Request, { params }: Context) {
  if (!isSameApprovalOrigin(request)) return errorResponse("Origen no permitido.", 403);
  try {
    const access = await getCreditWarrantyAccess();
    if (access.status !== 200) return errorResponse(access.error, access.status);
    const id = parseNumericRouteId((await params).id);
    if (!id) return errorResponse("Crédito inválido.", 400);
    const body = await request.json().catch(() => null);
    const now = new Date();

    if (body?.action === "open") {
      const receivedOn = parseWarrantyDay(body.receivedOn);
      if (!receivedOn || receivedOn > dayInColombia(now)) return errorResponse("Ingresa una fecha de recepción válida y que no sea futura.", 400);
      if (body.note != null && typeof body.note !== "string") return errorResponse("Observación inválida.", 400);
      const note = body.note?.trim() || null;
      if (note && note.length > CREDIT_WARRANTY_NOTE_MAX_LENGTH) return errorResponse(`La observación admite hasta ${CREDIT_WARRANTY_NOTE_MAX_LENGTH} caracteres.`, 400);

      const result = await openCreditWarranty(id, access.scope, access.actorKey, receivedOn, note, now);
      if (result.result === "missing") return errorResponse("Crédito no encontrado.", 404);
      if (result.result === "annulled") return errorResponse("El crédito está anulado.", 409);
      return Response.json({ case: result.case }, { status: 201 });
    }

    if (body?.action === "close" && isWarrantyCaseId(body.caseId)) {
      const result = await closeCreditWarranty(id, body.caseId, access.scope, access.actorKey, now);
      if (!result) return errorResponse("Garantía no encontrada.", 404);
      return Response.json({ case: result });
    }

    return errorResponse("Acción inválida.", 400);
  } catch (error) {
    if (typeof error === "object" && error && "code" in error && error.code === "P2002") {
      return errorResponse("Este crédito ya tiene una garantía en proceso. Actualiza la ficha para consultarla.", 409);
    }
    return errorResponse("No se pudo guardar la garantía.", 500);
  }
}
