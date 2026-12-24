import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getDataCreditoPublicConfig } from "@/lib/datacredito";
import { getDataCreditoCentralAdmin, getDataCreditoRetryReleaseActor } from "@/lib/datacredito/admin-access";
import { getDataCreditoAdministrativeRejectionCandidate } from "@/lib/datacredito/admin-rejection-storage";
import { lookupEarlyRequery, type EarlyRequeryCandidate } from "@/lib/datacredito/admin-early-requery-storage";
import { CreditApprovalError } from "@/lib/credit-approval";
import { readApprovalRequest } from "@/lib/credit-approval-http";
import {
  DataCreditoAdminRetryError,
  findDataCreditoAdminRetryCandidate,
} from "@/lib/datacredito/admin-retry-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
};

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

export async function POST(request: Request) {
  const access = await getDataCreditoRetryReleaseActor();
  if (!access.ok) {
    return json(
      {
        ok: false,
        code: access.status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN",
        error:
          access.status === 401
            ? "No autenticado"
            : "No tienes permiso para liberar consultas DataCrédito.",
      },
      access.status
    );
  }

  const correlationId = randomUUID();
  try {
    const input = await readApprovalRequest(request, { maxBytes: 1024 });
    if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(key => key !== "documentNumber")) {
      return json(
        {
          ok: false,
          code: "INVALID_REQUEST",
          error: "Envía una cédula válida para realizar la búsqueda.",
          correlationId,
        },
        400
      );
    }
    const body = input as Record<string, unknown>;

    const result = await findDataCreditoAdminRetryCandidate({
      documentNumber: body.documentNumber,
      providerEnvironment: getDataCreditoPublicConfig().environment,
    });
    if (!result) {
      return json(
        {
          ok: false,
          code: "ASSESSMENT_NOT_FOUND",
          error:
            "No se encontró una consulta DataCrédito vigente para la cédula indicada.",
          correlationId,
        },
        404
      );
    }
    const centralAccess = await getDataCreditoCentralAdmin();
    const adminRejection = centralAccess.ok
      ? { canReject: true, ...await getDataCreditoAdministrativeRejectionCandidate({
          assessmentId: result.assessmentId,
          documentNumber: String(body.documentNumber || ""),
          providerEnvironment: getDataCreditoPublicConfig().environment,
          ...(result.draftId ? { solicitudId: result.draftId } : {}),
        }) }
      : { canReject: false, eligible: false, eligibilityMessage: "Revisión exclusiva del administrador central.", decision: null, solicitudId: null };
    const retryAccess = result.retryKind === "AMBIGUOUS_PROVIDER" && !centralAccess.ok && !result.alreadyAuthorized
      ? { eligible: false, eligibilityCode: "CENTRAL_ADMIN_REQUIRED",
          eligibilityMessage: "La liberación por resultado incierto requiere al administrador central y la aceptación del posible nuevo cobro." }
      : {};
    // The individual requery is a Central-only capability, independent of the
    // technical release available to nominal approval analysts.
    let earlyRequery: EarlyRequeryCandidate | null = null;
    let earlyRequeryError: string | undefined;
    if (centralAccess.ok && centralAccess.user.id === access.user.id) {
      try {
        earlyRequery = await lookupEarlyRequery({
          documentNumber: body.documentNumber,
          providerEnvironment: getDataCreditoPublicConfig().environment,
          actorUserId: centralAccess.user.id,
        });
      } catch (error) {
        earlyRequeryError = "No se pudo verificar la autorización de una nueva consulta. Vuelve a buscar la cédula.";
        console.error("[datacredito-early-requery-search]", {
          correlationId,
          errorType: error instanceof Error ? error.name : "UnknownError",
        });
      }
    }
    return json({ ok: true, result: {
      ...result, ...retryAccess, adminRejection,
      ...(centralAccess.ok && centralAccess.user.id === access.user.id
        ? { earlyRequery, earlyRequeryError } : {}),
    }, correlationId });
  } catch (error) {
    if (error instanceof DataCreditoAdminRetryError || error instanceof CreditApprovalError) {
      return json(
        {
          ok: false,
          code: error.code,
          error: error.message,
          correlationId,
        },
        error.status
      );
    }
    console.error("[datacredito-admin-retry-search]", {
      correlationId,
      errorType: error instanceof Error ? error.name : "UnknownError",
    });
    return json(
      {
        ok: false,
        code: "RETRY_SEARCH_UNAVAILABLE",
        error: "No se pudo buscar la consulta DataCrédito.",
        correlationId,
      },
      500
    );
  }
}
