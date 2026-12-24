import { randomUUID } from "node:crypto";
import { getDataCreditoCentralAdmin } from "@/lib/datacredito/admin-access";
import {
  createPercentageAuthorization,
  lookupPercentageAuthorization,
  PercentageAuthorizationError,
} from "@/lib/datacredito/percentage-authorization-storage";
import { CreditApprovalError } from "@/lib/credit-approval";
import { readApprovalRequest } from "@/lib/credit-approval-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ allyId: string }> };
type Result = Awaited<ReturnType<typeof lookupPercentageAuthorization>>;

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store, max-age=0",
      Pragma: "no-cache",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

const errorMessages: Record<string, string> = {
  PERCENTAGE_AUTHORIZATION_INPUT_INVALID: "Revisa los datos de la autorización individual.",
  PERCENTAGE_AUTHORIZATION_DOCUMENT_INVALID: "Ingresa una cédula válida.",
  PERCENTAGE_AUTHORIZATION_REASON_INVALID: "Escribe un motivo de entre 10 y 500 caracteres.",
  PERCENTAGE_AUTHORIZATION_IDEMPOTENCY_KEY_INVALID: "La solicitud de autorización no es válida.",
  PERCENTAGE_AUTHORIZATION_CENTRAL_ADMIN_REQUIRED: "Acceso reservado a administración central.",
  PERCENTAGE_AUTHORIZATION_ALLY_NOT_FOUND: "El aliado no está disponible.",
  PERCENTAGE_AUTHORIZATION_SOURCE_NOT_ELIGIBLE: "El rechazo ya no reúne las condiciones para una autorización individual. Vuelve a buscar la cédula.",
  PERCENTAGE_AUTHORIZATION_ALREADY_AUTHORIZED: "La solicitud ya cuenta con una autorización individual. Vuelve a buscar la cédula.",
  PERCENTAGE_AUTHORIZATION_MUTATION_CONFLICT: "La solicitud de autorización cambió. Vuelve a buscar la cédula.",
  PERCENTAGE_AUTHORIZATION_SCHEMA_NOT_READY: "El control de autorizaciones individuales aún no está disponible.",
  PERCENTAGE_AUTHORIZATION_AUDIT_NOT_CONFIGURED: "No se pudo verificar el control de autorizaciones individuales.",
};

function publicResult({ candidate }: Result) {
  if (!candidate) return { candidate: null };
  const { sourceSolicitudId, decidedAt, queryPercentage, expiresAt, authorization } = candidate;
  return {
    candidate: {
      sourceSolicitudId,
      decidedAt,
      queryPercentage,
      expiresAt,
      authorization: authorization ? {
        status: authorization.status,
        targetSolicitudId: authorization.targetSolicitudId,
        authorizedAt: authorization.authorizedAt,
        expiresAt: authorization.expiresAt,
      } : null,
    },
  };
}

export async function POST(request: Request, context: Context) {
  const correlationId = randomUUID();
  const invalid = () => json({
    ok: false, code: "INVALID_REQUEST",
    error: "Revisa los datos y confirma la autorización individual.", correlationId,
  }, 400);

  try {
    const access = await getDataCreditoCentralAdmin();
    if (!access.ok) return json({
      ok: false, code: access.status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN",
      error: "Acceso reservado a administración central.", correlationId,
    }, access.status);

    const rawAllyId = (await context.params).allyId;
    if (!/^[1-9]\d{0,9}$/.test(rawAllyId) || Number(rawAllyId) > 2147483647) return invalid();
    if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
      return json({ ok: false, code: "INVALID_REQUEST", error: "Petición no admitida.", correlationId }, 403);
    }

    const input = await readApprovalRequest(request, { maxBytes: 4096 });
    if (!input || typeof input !== "object" || Array.isArray(input)) return invalid();
    const body = input as Record<string, unknown>;
    if (typeof body.documentNumber !== "string") return invalid();

    const scope = { allyId: Number(rawAllyId), documentNumber: body.documentNumber, actorUserId: access.user.id };
    if (body.action === "buscar") {
      if (Object.keys(body).some(key => !["action", "documentNumber"].includes(key))) return invalid();
      return json({ ok: true, ...publicResult(await lookupPercentageAuthorization(scope)), correlationId });
    }
    if (body.action === "autorizar") {
      const fields = ["action", "documentNumber", "sourceSolicitudId", "reason", "mutationId", "confirmed"];
      if (Object.keys(body).some(key => !fields.includes(key)) ||
          body.confirmed !== true || typeof body.sourceSolicitudId !== "number" ||
          typeof body.reason !== "string" || typeof body.mutationId !== "string") return invalid();
      const result = await createPercentageAuthorization({
        ...scope, sourceSolicitudId: body.sourceSolicitudId, reason: body.reason, mutationId: body.mutationId,
      });
      return json({ ok: true, ...publicResult(result), correlationId });
    }
    return invalid();
  } catch (error) {
    if (error instanceof PercentageAuthorizationError && Object.hasOwn(errorMessages, error.code)) {
      return json({ ok: false, code: error.code, error: errorMessages[error.code], correlationId }, error.status);
    }
    if (error instanceof CreditApprovalError) {
      if (error.code === "INVALID_ORIGIN") {
        return json({ ok: false, code: "INVALID_ORIGIN", error: "Realiza la operación desde FINSER PAY.", correlationId }, 403);
      }
      if (error.code === "INVALID_REQUEST") return invalid();
    }
    console.error("[datacredito-percentage-authorization]", { correlationId });
    return json({
      ok: false, code: "PERCENTAGE_AUTHORIZATION_UNAVAILABLE",
      error: "No se pudo verificar la operación. Vuelve a buscar la cédula o reintenta con los mismos datos.",
      correlationId,
    }, 503);
  }
}
