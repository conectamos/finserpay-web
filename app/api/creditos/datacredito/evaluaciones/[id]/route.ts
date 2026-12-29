import { completeMissingDataCreditoIdentity, getDataCreditoCustomerIdentityForDisplay } from "@/lib/datacredito/customer-identity";
import { getDataCreditoAdministrativeRejection } from "@/lib/datacredito/admin-rejection-storage";
import { NextResponse } from "next/server";
import { assertDocumentNotBlacklisted } from "@/lib/document-blacklist";
import { documentBlacklistErrorResponse } from "@/lib/document-blacklist-response";
import { getSessionUser } from "@/lib/auth";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import { isPaidCreditCaseScope } from "@/lib/datacredito/paid-credit-case-scope";
import { getActiveSolicitudCreditContext } from "@/lib/solicitudes-storage";
import { getDataCreditoPublicConfig } from "@/lib/datacredito";
import { normalizeDataCreditoPlatform } from "@/lib/datacredito/policy";
import {
  buildDataCreditoIdentityHashes,
  dataCreditoAssessmentMatchesScope,
  getDataCreditoAssessmentById,
  getDataCreditoAssessmentDocumentState,
  getDataCreditoAssessmentResumeIdentity,
  getApprovedDataCreditoAssessmentForCredit,
  normalizeDataCreditoDocument,
  normalizeDataCreditoSurname,
  serializeDataCreditoAssessment,
  type DataCreditoAssessmentScope,
} from "@/lib/datacredito/storage";
import { isAdminRole } from "@/lib/roles";
import { getSellerSessionUser } from "@/lib/seller-auth";
import {
  canOperateSolicitud,
  canActAsAllySalesAdmin,
  isDirectSalesProfile,
} from "@/lib/solicitud-operation-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: "No autenticado" }, { status: 401 });
  }

  const admin = isAdminRole(user.rolNombre);
  const seller = admin ? null : await getSellerSessionUser(user);
  if (!admin && !isDirectSalesProfile(seller?.tipoPerfil)) {
    return NextResponse.json(
      { ok: false, error: "Selecciona e ingresa con un perfil comercial" },
      { status: 403 }
    );
  }
  const central = admin && isFinserPayCentralAlly(user.aliadoAccesoCodigo);

  const { id } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    return NextResponse.json({ ok: false, error: "Evaluacion no encontrada" }, { status: 404 });
  }

  const requestUrl = new URL(request.url);
  const requestedDraftId = requestUrl.searchParams.get("draftId");
  const draftId =
    requestedDraftId && /^\d+$/.test(requestedDraftId)
      ? Number(requestedDraftId)
      : null;
  const requestedPlatform = requestUrl.searchParams.get("platform");
  const requestedDocumentNumber = requestUrl.searchParams.get("documentNumber");
  const requestedFirstSurname = requestUrl.searchParams.get("firstSurname");
  const expectedPlatform =
    requestedPlatform === null
      ? null
      : normalizeDataCreditoPlatform(requestedPlatform);
  if (requestedPlatform !== null && !expectedPlatform) {
    return NextResponse.json(
      {
        ok: false,
        status: "NO_EVALUADO",
        code: "INVALID_PLATFORM",
        error: "La plataforma debe ser ANDROID o IPHONE.",
      },
      { status: 400 }
    );
  }

  try {
    const row = await getDataCreditoAssessmentById(id);
    const requestedDraft =
      row && draftId ? await getActiveSolicitudCreditContext(draftId, true) : null;
    const authorizedDraft = Boolean(
      canOperateSolicitud({
        central,
        admin: canActAsAllySalesAdmin(user),
        userId: user.id,
        seller,
        viewerAllyId: user.aliadoId,
        owner: requestedDraft,
      }) &&
        requestedDraft?.dataCreditoAssessmentId &&
        requestedDraft.dataCreditoAssessmentId.toLowerCase() === id.toLowerCase()
    );
    if (draftId && !authorizedDraft) {
      return NextResponse.json(
        { ok: false, error: "Evaluacion no encontrada" },
        { status: 404 }
      );
    }
    const scope: DataCreditoAssessmentScope = requestedDraft
      ? {
          userId: requestedDraft.usuarioId,
          sellerId: requestedDraft.vendedorId,
          sedeId: requestedDraft.sedeId,
          aliadoId: requestedDraft.aliadoId,
        }
      : {
          userId: user.id,
          sellerId: seller?.id || null,
          sedeId: user.sedeId,
          aliadoId: user.aliadoId || null,
        };
    if (!row || !dataCreditoAssessmentMatchesScope(row, scope)) {
      return NextResponse.json(
        { ok: false, error: "Evaluacion no encontrada" },
        { status: 404 }
      );
    }

    if (
      draftId &&
      (!requestedDraft?.dataCreditoAssessmentId ||
        requestedDraft.dataCreditoAssessmentId.toLowerCase() !== id.toLowerCase())
    ) {
      return NextResponse.json(
        { ok: false, error: "Evaluacion no encontrada" },
        { status: 404 }
      );
    }

    const draftDocument = requestedDraft?.clienteDocumento || "";
    const draftSurname = requestedDraft?.clientePrimerApellido || "";
    const draftIdentity =
      draftId && draftDocument && draftSurname
        ? buildDataCreditoIdentityHashes({
            documentNumber: draftDocument,
            firstSurname: draftSurname,
          })
        : null;
    const draftIdentityMatches = Boolean(
      draftIdentity &&
        draftIdentity.documentHash === row.documentHash &&
        draftIdentity.surnameHash === row.surnameHash
    );
    const resumeIdentity =
      draftId && requestedDraft && !draftIdentityMatches
        ? await getDataCreditoAssessmentResumeIdentity(
            id,
            requestedDraft.clienteDocumento
          )
        : null;
    const identityDocument = draftId
      ? resumeIdentity?.documentNumber || draftDocument
      : requestedDocumentNumber || "";
    const identitySurname = draftId
      ? resumeIdentity?.firstSurname || draftSurname
      : requestedFirstSurname || "";
    if (!identityDocument || !identitySurname) {
      return NextResponse.json(
        {
          ok: false,
          status: "NO_EVALUADO",
          code: "ASSESSMENT_IDENTITY_REQUIRED",
          error: "Debes identificar al titular de la solicitud antes de retomar la evaluacion.",
        },
        { status: 409 }
      );
    }

    if (
      draftId ||
      requestedDocumentNumber !== null ||
      requestedFirstSurname !== null
    ) {
      const identity = buildDataCreditoIdentityHashes({
        documentNumber: identityDocument,
        firstSurname: identitySurname,
      });

      if (
        !identityDocument ||
        !identitySurname ||
        identity.documentHash !== row.documentHash ||
        identity.surnameHash !== row.surnameHash
      ) {
        return NextResponse.json(
          {
            ok: false,
            status: "NO_EVALUADO",
            code: "ASSESSMENT_IDENTITY_MISMATCH",
            error:
              "La cedula o el primer apellido ya no coinciden con la consulta de DataCredito. Recarga los datos del titular antes de continuar.",
            correlationId: row.correlationId,
          },
          { status: 409 }
        );
      }
    }

    await assertDocumentNotBlacklisted(identityDocument);
    if (draftDocument) {
      await assertDocumentNotBlacklisted(draftDocument);
    }

    if (expectedPlatform && row.platform !== expectedPlatform) {
      return NextResponse.json(
        {
          ok: false,
          status: "NO_EVALUADO",
          code: "ASSESSMENT_PLATFORM_MISMATCH",
          error: "La evaluacion corresponde a otra plataforma.",
          correlationId: row.correlationId,
        },
        { status: 409 }
      );
    }

    if (row.consumedAt) {
      return NextResponse.json(
        {
          ok: false,
          status: "NO_EVALUADO",
          code: "ASSESSMENT_CONSUMED",
          error: "Esta evaluacion ya fue utilizada en una solicitud",
          creditId: row.creditId,
          correlationId: row.correlationId,
        },
        { status: 409 }
      );
    }

    const documentState = await getDataCreditoAssessmentDocumentState(row);
    if (documentState.consumedElsewhere) {
      return NextResponse.json(
        {
          ok: false,
          status: "NO_EVALUADO",
          code: "ASSESSMENT_CONSUMED_ELSEWHERE",
          error: "La consulta vigente ya fue utilizada en otra solicitud.",
          correlationId: row.correlationId,
        },
        { status: 409 }
      );
    }
    if (documentState.inProgress) {
      return NextResponse.json(
        {
          ok: false,
          status: "NO_EVALUADO",
          code: "EVALUATION_IN_PROGRESS",
          error: "La evaluacion ya se esta utilizando en otra solicitud.",
          correlationId: row.correlationId,
        },
        { status: 409 }
      );
    }

    const provider = getDataCreditoPublicConfig();
    if (row.providerEnvironment !== provider.environment) {
      return NextResponse.json(
        {
          ok: false,
          status: "NO_EVALUADO",
          code: "ASSESSMENT_ENVIRONMENT_MISMATCH",
          error: "La evaluacion corresponde a otro ambiente de DataCredito.",
          correlationId: row.correlationId,
        },
        { status: 409 }
      );
    }

    // A query's reuse window and an already approved draft's lifetime are
    // different. Only the same live, server-bound draft keeps its original offer.
    const draftApproval = row.status === "APROBADO" && draftId
      ? await getApprovedDataCreditoAssessmentForCredit({
          assessmentId: row.id, solicitudId: draftId,
          documentNumber: normalizeDataCreditoDocument(identityDocument),
          firstSurname: normalizeDataCreditoSurname(identitySurname),
          platform: row.platform, providerEnvironment: provider.environment, ...scope,
        })
      : null;
    if (row.status === "APROBADO" && draftId && !draftApproval) {
      return NextResponse.json({ ok: false, status: "NO_EVALUADO", code: "ASSESSMENT_DRAFT_NOT_AVAILABLE",
        error: "La aprobación ya no está disponible para esta solicitud. Actualiza el expediente.",
        correlationId: row.correlationId }, { status: 409 });
    }
    const approval = draftApproval || row;
    const expiresAt = new Date(approval.draftApprovalExpiresAt || approval.expiresAt);
    if (!Number.isFinite(expiresAt.getTime()) || expiresAt <= new Date()) {
      return NextResponse.json(
        {
          ok: false,
          status: "NO_EVALUADO",
          code: "ASSESSMENT_EXPIRED",
          error: "La evaluacion vencio. Realiza una nueva consulta.",
          correlationId: row.correlationId,
        },
        { status: 410 }
      );
    }

    if (row.status === "PENDING") {
      return NextResponse.json(
        {
          ok: false,
          status: "NO_EVALUADO",
          code: "EVALUATION_IN_PROGRESS",
          error: "La evaluacion continua en proceso",
          correlationId: row.correlationId,
        },
        { status: 202 }
      );
    }

    const administrativelyRejected = row.status === "NO_EVALUADO" && Boolean(await getDataCreditoAdministrativeRejection({
      assessmentId: row.id,
    }));

    if (["APROBADO", "NO_EVALUADO", "RECHAZADO"].includes(row.status) &&
        draftId && requestedDraft) {
      // The provider result remains immutable. A separate, scoped internal
      // authorization may permit this exact draft to continue without a query.
      const { getCreditRiskAuthorizationForDraft } = await import("@/lib/datacredito/risk-exception");
      const authorization = await getCreditRiskAuthorizationForDraft({
        ...scope, solicitudId: requestedDraft.id, assessmentId: row.id,
        documentNumber: normalizeDataCreditoDocument(identityDocument),
        firstSurname: normalizeDataCreditoSurname(identitySurname),
        platform: row.platform, providerEnvironment: provider.environment,
      });
      if (authorization?.source === "INTERNAL_EXCEPTION" && authorization.exceptionId &&
          (!administrativelyRejected || authorization.authorizationKind === "MANUAL_SALE") &&
          (authorization.authorizationKind === "MANUAL_SALE" || row.status === "NO_EVALUADO" ||
            (row.status === "RECHAZADO" && isPaidCreditCaseScope({ solicitudId: draftId, assessmentId: row.id })))) {
        return NextResponse.json({
          ok: true, ...serializeDataCreditoAssessment(row),
          solicitudId: requestedDraft.id,
          documentNumber: normalizeDataCreditoDocument(identityDocument),
          firstSurname: normalizeDataCreditoSurname(identitySurname),
          identity: await getDataCreditoCustomerIdentityForDisplay(row),
          creditAuthorization: {
            source: "INTERNAL_EXCEPTION", exceptionId: authorization.exceptionId,
            ...(authorization.authorizationKind ? { authorizationKind: authorization.authorizationKind } : {}),
            solicitudId: requestedDraft.id, assessmentId: row.id,
            offer: { ...authorization.offer, policyVersion: authorization.policyVersion },
            expiresAt: authorization.expiresAt.toISOString(),
          },
        });
      }
    }

    if (administrativelyRejected) {
      return NextResponse.json({
        ok: false, status: "NO_EVALUADO", code: "ADMINISTRATIVE_REJECTION",
        error: "Solicitud rechazada por revisión administrativa de FINSER: información insuficiente para evaluar. La respuesta de DataCrédito se conserva sin cambios.",
        correlationId: row.correlationId,
        administrativeDecision: { source: "FINSER_ADMIN", status: "RECHAZADA" },
      }, { status: 409, headers: { "Cache-Control": "private, no-store, max-age=0" } });
    }

    if (row.status === "NO_EVALUADO") {
      return NextResponse.json(
        {
          ok: false,
          status: "NO_EVALUADO",
          code: row.errorCode || "EVALUATION_ERROR",
          error: row.errorCode === "NO_EVALUABLE_INFORMATION"
            ? "La respuesta de DataCrédito no contiene datos válidos suficientes para evaluar esta solicitud. Solicita revisión de la respuesta guardada antes de repetir la consulta."
            : row.errorCode === "POLICY_SCORE_BAND_UNCONFIGURED"
              ? "La política vigente no tiene configurada una banda para puntajes de 951 a 1000. Solicita a Administración Central revisar la configuración antes de realizar una nueva consulta."
              : "No fue posible completar la evaluacion crediticia",
          correlationId: row.correlationId,
        },
        { status: 422 }
      );
    }

    return NextResponse.json({
      ok: true,
      ...serializeDataCreditoAssessment(approval), identity: await getDataCreditoCustomerIdentityForDisplay(row),
      ...(draftId
        ? {
            documentNumber: normalizeDataCreditoDocument(identityDocument),
            firstSurname: normalizeDataCreditoSurname(identitySurname),
          }
        : {}),
    });
  } catch (error) {
    const blacklistResponse = documentBlacklistErrorResponse(error);
    if (blacklistResponse) return blacklistResponse;
    console.error("ERROR GET EVALUACION DATACREDITO:", {
      id,
      errorType: error instanceof Error ? error.name : "UnknownError",
    });
    return NextResponse.json(
      { ok: false, error: "No se pudo consultar la evaluacion" },
      { status: 500 }
    );
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const user = await getSessionUser();
  if (!user || !isAdminRole(user.rolNombre)) return NextResponse.json({ error: "Requiere revisión de un administrador autorizado" }, { status: 403 });
  const { id } = await context.params;
  const row = await getDataCreditoAssessmentById(id);
  if (!row) return NextResponse.json({ error: "Evaluación no encontrada" }, { status: 404 });
  try {
    const input = await request.json();
    let authorizedDraftId: number | undefined;
    if (row.status === "NO_EVALUADO" || row.status === "RECHAZADO") {
      const draftId = Number(input.draftId);
      if (!isFinserPayCentralAlly(user.aliadoAccesoCodigo) || !Number.isSafeInteger(draftId) || draftId <= 0) {
        return NextResponse.json({ error: "Requiere revisión del administrador central de la solicitud autorizada" }, { status: 403 });
      }
      const draft = await getActiveSolicitudCreditContext(draftId);
      if (!draft || draft.dataCreditoAssessmentId !== row.id) return NextResponse.json({ error: "Evaluación no encontrada" }, { status: 404 });
      const scope = { userId: draft.usuarioId, sellerId: draft.vendedorId, sedeId: draft.sedeId, aliadoId: draft.aliadoId };
      const { getActiveCreditRiskExceptionForDraft } = await import("@/lib/datacredito/risk-exception");
      const authorization = await getActiveCreditRiskExceptionForDraft({
        ...scope, solicitudId: draft.id, assessmentId: row.id,
        documentNumber: normalizeDataCreditoDocument(draft.clienteDocumento),
        platform: row.platform, providerEnvironment: getDataCreditoPublicConfig().environment,
      });
      if (!authorization || authorization.id !== String(input.creditRiskExceptionId || "") ||
          (row.status === "RECHAZADO" && authorization.authorizationKind !== "MANUAL_SALE" &&
            !isPaidCreditCaseScope({ solicitudId: draftId, assessmentId: row.id }))) {
        return NextResponse.json({ error: "La autorización interna no está vigente para esta solicitud" }, { status: 409 });
      }
      authorizedDraftId = draft.id;
    } else if (row.status !== "APROBADO" || row.consumedAt) {
      return NextResponse.json({ error: "La identidad de esta solicitud ya no admite cambios" }, { status: 409 });
    } else if (row.sedeId !== user.sedeId || row.aliadoId !== (user.aliadoId || null)) {
      return NextResponse.json({ error: "Evaluación no encontrada" }, { status: 404 });
    }
    const identity = await completeMissingDataCreditoIdentity(row, input, { userId: user.id, sellerId: null }, authorizedDraftId);
    return NextResponse.json({ ok: true, identity });
  } catch (error) {
    return NextResponse.json({ error: "No se pudo completar la identidad. Solo se admiten datos ausentes, del documento consultado.", code: error instanceof Error && error.message.startsWith("DATACREDITO_IDENTITY_") ? error.message : "DATACREDITO_IDENTITY_REVIEW_FAILED" }, { status: 409 });
  }
}
