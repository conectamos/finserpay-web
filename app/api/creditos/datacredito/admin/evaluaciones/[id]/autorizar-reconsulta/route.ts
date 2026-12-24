import { randomUUID } from "node:crypto";
import { CreditApprovalError } from "@/lib/credit-approval";
import { readApprovalRequest } from "@/lib/credit-approval-http";
import { getDataCreditoPublicConfig } from "@/lib/datacredito";
import { getDataCreditoCentralAdmin } from "@/lib/datacredito/admin-access";
import {
  authorizeEarlyRequery,
  EarlyRequeryError,
} from "@/lib/datacredito/admin-early-requery-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const responseHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
};

function json(body: Record<string, unknown>, status = 200) {
  return Response.json(body, { status, headers: responseHeaders });
}

const errorMessages: Record<string, string> = {
  INVALID_DOCUMENT: "Ingresa la cédula exacta del titular.",
  INVALID_ASSESSMENT_ID: "La consulta seleccionada no es válida.",
  INVALID_MUTATION_ID: "La identificación de la autorización no es válida.",
  INVALID_REASON: "Escribe un motivo de entre 10 y 300 caracteres.",
  RISK_ACK_REQUIRED: "Confirma la aceptación del posible nuevo cobro.",
  CENTRAL_ADMIN_REQUIRED: "Esta autorización corresponde a la administración central.",
  SCHEMA_NOT_READY: "La autorización individual aún no está disponible.",
  ASSESSMENT_NOT_FOUND: "No se encontró la consulta seleccionada. Vuelve a buscar la cédula.",
  NOT_ELIGIBLE: "La consulta ya no reúne las condiciones de liberación individual. Vuelve a buscar la cédula.",
  STATE_CHANGED: "El estado de la consulta cambió. Vuelve a buscar la cédula antes de continuar.",
};

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const correlationId = randomUUID();
  const invalid = () => json({
    ok: false, code: "INVALID_REQUEST", error: "Revisa los datos y confirma la nueva consulta.",
    correlationId,
  }, 400);

  try {
    const access = await getDataCreditoCentralAdmin();
    if (!access.ok) return json({
      ok: false, code: access.status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN",
      error: "Solo la administración central puede autorizar una nueva consulta.", correlationId,
    }, access.status);

    if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
      return invalid();
    }
    const input = await readApprovalRequest(request, { maxBytes: 4096 });
    if (!input || typeof input !== "object" || Array.isArray(input)) return invalid();

    const body = input as Record<string, unknown>;
    const fields = ["documentNumber", "reason", "riskAcknowledged", "identityVerified", "confirmed", "mutationId"];
    if (Object.keys(body).some(key => !fields.includes(key)) ||
      typeof body.documentNumber !== "string" || !/^\d{3,13}$/.test(body.documentNumber) ||
      typeof body.reason !== "string" || typeof body.mutationId !== "string" ||
      body.riskAcknowledged !== true || body.identityVerified !== true || body.confirmed !== true) {
      return invalid();
    }

    const { id } = await context.params;
    const result = await authorizeEarlyRequery({
      assessmentId: id,
      documentNumber: body.documentNumber,
      reason: body.reason,
      riskAcknowledged: body.riskAcknowledged,
      mutationId: body.mutationId,
      providerEnvironment: getDataCreditoPublicConfig().environment,
      actorUserId: access.user.id,
    });
    return json({ ok: true, result, correlationId });
  } catch (error) {
    if (error instanceof EarlyRequeryError && Object.hasOwn(errorMessages, error.code)) {
      return json({ ok: false, code: error.code, error: errorMessages[error.code], correlationId }, error.status);
    }
    if (error instanceof CreditApprovalError) {
      if (error.code === "INVALID_ORIGIN") return json({
        ok: false, code: "INVALID_ORIGIN", error: "Realiza la operación desde FINSER PAY.", correlationId,
      }, 403);
      if (error.code === "INVALID_REQUEST") return invalid();
    }
    console.error("[datacredito-early-requery-authorize]", { correlationId, errorType: error instanceof Error ? error.name : "UnknownError" });
    return json({
      ok: false, code: "EARLY_REQUERY_UNAVAILABLE",
      error: "No se pudo confirmar la autorización. Vuelve a buscar la cédula o reintenta con los mismos datos.",
      correlationId,
    }, 503);
  }
}
