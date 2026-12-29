import { getDataCreditoCustomerIdentityForDisplay } from "@/lib/datacredito/customer-identity";
import { findRecentDataCreditoAdministrativeRejection } from "@/lib/datacredito/admin-rejection-storage";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { assertDocumentNotBlacklisted } from "@/lib/document-blacklist";
import { documentBlacklistErrorResponse } from "@/lib/document-blacklist-response";
import { resolveDataCreditoConfig } from "@/lib/datacredito/config";
import prisma from "@/lib/prisma";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import { getSessionUser } from "@/lib/auth";
import { SecondCreditAuthorizationError } from "@/lib/second-credit-authorization-core";
import { assertSecondCreditEligibility } from "@/lib/second-credit-authorization";
import {
  allowsDataCreditoNonProductionProvider,
  DataCreditoError,
  getDataCreditoPublicConfig,
  queryDataCreditoNaturalPerson,
} from "@/lib/datacredito";
import { buildDataCreditoAdminRiskSummary } from "@/lib/datacredito/admin-report";
import { isDataCreditoUniqueViolation } from "@/lib/datacredito/database-errors";
import {
  serializeDataCreditoDailyQuota,
  type DataCreditoDailyQuotaSnapshot,
} from "@/lib/datacredito/daily-quota";
import {
  DATACREDITO_LEGACY_MAX_SCORE,
  DATACREDITO_MAX_SCORE,
  DATACREDITO_MIN_SCORE,
  DATACREDITO_NO_INFORMATION_SCORE,
  isDataCreditoNoInformationScore,
  normalizeDataCreditoPlatform,
  resolveDataCreditoDecision,
  resolveDataCreditoPolicyBand,
} from "@/lib/datacredito/policy";
import {
  completeDataCreditoAssessmentWithSecureRecord,
  failDataCreditoAssessmentWithSecureRecord,
  storePendingDataCreditoSecureRecord,
} from "@/lib/datacredito/admin-storage";
import {
  assertDataCreditoSecureRecordConfigured,
  DataCreditoSecureRecordConfigurationError,
  DataCreditoSecureRecordValidationError,
  encryptDataCreditoSecureRecord,
} from "@/lib/datacredito/secure-record";
import {
  buildDataCreditoIdentityHashes,
  DataCreditoStorageConfigurationError,
  failDataCreditoAssessment,
  failDataCreditoAssessmentBeforeProviderDispatch,
  getAssignedDataCreditoPolicy,
  getDataCreditoAssessmentById,
  getApprovedDataCreditoAssessmentForCredit,
  dataCreditoAssessmentMatchesScope,
  hashDataCreditoRequestMetadata,
  isDataCreditoAuditConfigured,
  normalizeDataCreditoDocument,
  normalizeDataCreditoSurname,
  reserveDataCreditoAssessment,
  reuseDataCreditoAssessment,
  serializeDataCreditoAssessment,
  type DataCreditoAssessmentScope,
  type DataCreditoDailyQuotaReservation,
} from "@/lib/datacredito/storage";
import { canRecoverAssessmentIdentityMismatch, canRecoverPendingAssessment } from "@/lib/datacredito/resume-gate";
import { getLatestFirmaSeguroProcessByDraft, tryAcquireSolicitudOperationLock } from "@/lib/firmaseguro-storage";
import { isFirmaSeguroFailedStatus } from "@/lib/firmaseguro-status";
import { CREDIT_CURRENT_ORIGINATION_TERMS_ERROR_CODE, hasCurrentCreditOriginationTerms } from "@/lib/credit-current-origination-terms";
import { isAdminRole } from "@/lib/roles";
import { getSellerSessionUser } from "@/lib/seller-auth";
import {
  canOperateSolicitud,
  canActAsAllySalesAdmin,
  canOriginateSolicitud,
} from "@/lib/solicitud-operation-access";
import {
  ActiveSolicitudConflictError,
  attachDataCreditoToSolicitud,
  getActiveSolicitudCreditContext,
  markSolicitudDataCreditoRecoverablePending,
  markSolicitudDataCreditoTechnicalError,
  reserveSolicitudForIdentity,
  SolicitudDataCreditoLinkError,
} from "@/lib/solicitudes-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function internalRejectionResponse(correlationId: string) {
  return NextResponse.json({ ok: true, status: "RECHAZADO", source: "FINSER", correlationId },
    { headers: { "Cache-Control": "private, no-store" } });
}

function administrativeRejectionResponse(correlationId: string) {
  return NextResponse.json({
    ok: false, status: "NO_EVALUADO", code: "ADMINISTRATIVE_REJECTION", correlationId,
    error: "Solicitud rechazada por revisión administrativa de FINSER: información insuficiente para evaluar. La respuesta de DataCrédito se conserva sin cambios.",
    administrativeDecision: { source: "FINSER_ADMIN", status: "RECHAZADA" },
  }, { status: 409, headers: { "Cache-Control": "private, no-store, max-age=0" } });
}

type EvaluationBody = {
  solicitudId?: unknown;
  documentNumber?: unknown;
  firstSurname?: unknown;
  platform?: unknown;
  consentAccepted?: unknown;
  reuseOnly?: unknown;
  refreshFinancialTerms?: unknown;
};

async function canRefreshFinancialTerms(input: {
  requested: boolean;
  reuseOnly: boolean;
  context: Awaited<ReturnType<typeof getActiveSolicitudCreditContext>> | null;
  documentNumber: string;
  firstSurname: string;
  platform: string;
}) {
  const context = input.context;
  if (!input.requested || !input.reuseOnly || !context?.dataCreditoAssessmentId) return false;
  if (normalizeDataCreditoDocument(context.clienteDocumento) !== input.documentNumber ||
      normalizeDataCreditoSurname(context.clientePrimerApellido) !== input.firstSurname ||
      normalizeDataCreditoPlatform(context.plataforma) !== input.platform) return false;
  const assessment = await getDataCreditoAssessmentById(context.dataCreditoAssessmentId);
  const identity = buildDataCreditoIdentityHashes(input);
  if (!assessment || assessment.status !== "APROBADO" || assessment.consumedAt || assessment.creditId ||
      assessment.claimTokenHash || assessment.documentHash !== identity.documentHash ||
      assessment.surnameHash !== identity.surnameHash || assessment.platform !== input.platform ||
      assessment.userId !== context.usuarioId || assessment.sellerId !== context.vendedorId ||
      assessment.sedeId !== context.sedeId || assessment.aliadoId !== context.aliadoId ||
      hasCurrentCreditOriginationTerms(assessment.offer?.financialSettings)) return false;
  const signature = await getLatestFirmaSeguroProcessByDraft(context.id);
  // A remote request may still complete after a timeout. Only a terminal failure
  // without a signed document permits replacement of its unsigned offer.
  if (signature && (signature.creditoId || signature.completedAt || signature.signedDocumentBase64 ||
      !isFirmaSeguroFailedStatus(signature.status))) return false;
  return true;
}

function technicalResponse(input: {
  correlationId: string;
  code: string;
  error: string;
  status: number;
  solicitudId?: number;
  dailyQuota?: DataCreditoDailyQuotaSnapshot;
}) {
  console.warn("DATACREDITO_EVALUATION_RESPONSE", {
    correlationId: input.correlationId,
    code: input.code,
    status: input.status,
  });
  return NextResponse.json(
    {
      ok: false,
      status: "NO_EVALUADO",
      error: input.error,
      code: input.code,
      correlationId: input.correlationId,
      ...(input.solicitudId ? { solicitudId: input.solicitudId } : {}),
      ...(input.dailyQuota ? { dailyQuota: input.dailyQuota } : {}),
    },
    { status: input.status }
  );
}

async function solicitudTechnicalResponse(input: {
  percentageControlled: boolean;
  correlationId: string;
  code: string;
  error: string;
  status: number;
  solicitudId: number;
  plataforma?: string | null;
}) {
  const { solicitudId, plataforma, percentageControlled, ...response } = input;
  try {
    await markSolicitudDataCreditoTechnicalError({
      percentageControlled,
      solicitudId,
      errorCode: response.code,
      plataforma,
    });
  } catch (error) {
    if (error instanceof SolicitudDataCreditoLinkError) {
      return technicalResponse({
        correlationId: response.correlationId,
        code: error.code,
        error: error.message,
        status: error.status,
        solicitudId,
      });
    }
    throw error;
  }
  return technicalResponse({ ...response, solicitudId });
}

async function solicitudRecoverableResponse(input: {
  percentageControlled: boolean;
  correlationId: string;
  code: string;
  error: string;
  status: number;
  solicitudId: number;
  plataforma?: string | null;
  dailyQuota?: DataCreditoDailyQuotaSnapshot;
}) {
  const { solicitudId, plataforma, percentageControlled, ...response } = input;
  try {
    await markSolicitudDataCreditoRecoverablePending({
      percentageControlled,
      solicitudId,
      errorCode: response.code,
      plataforma,
    });
  } catch (error) {
    if (error instanceof SolicitudDataCreditoLinkError) {
      return technicalResponse({
        correlationId: response.correlationId,
        code: error.code,
        error: error.message,
        status: error.status,
        solicitudId,
      });
    }
    throw error;
  }
  return technicalResponse({ ...response, solicitudId });
}

function safeProviderValue(value: unknown, maximumLength: number) {
  const normalized = String(value || "")
    .replace(/[^A-Za-z0-9 _.:/-]/g, "")
    .trim();
  return normalized ? normalized.slice(0, maximumLength) : null;
}

function safeDuration(value: unknown) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 300_000 ? parsed : null;
}

function clientErrorStatus(error: DataCreditoError) {
  const status = Number(error.httpStatus);
  return [400, 409, 422, 429, 502, 503, 504].includes(status) ? status : 502;
}

function extractRequestMetadata(request: Request) {
  const forwardedFor = request.headers.get("x-forwarded-for") || "";
  const ip = forwardedFor.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "";
  const userAgent = request.headers.get("user-agent") || "";
  return {
    ipHash: hashDataCreditoRequestMetadata("ip", ip),
    userAgentHash: hashDataCreditoRequestMetadata("user-agent", userAgent),
  };
}

export async function POST(request: Request) {
  const correlationId = randomUUID();
  let pendingAssessmentId: string | null = null;
  let providerStartedAt: number | null = null;
  let dailyQuotaReservation: DataCreditoDailyQuotaReservation | null = null;
  let solicitudId: number | null = null;
  let percentageControlled = false;
  let financialTermsRefreshRequested = false;
  let solicitudOperationLock: Awaited<
    ReturnType<typeof tryAcquireSolicitudOperationLock>
  > = null;

  try {
    const user = await getSessionUser();
    if (!user) {
      return technicalResponse({
        correlationId,
        code: "UNAUTHENTICATED",
        error: "No autenticado",
        status: 401,
      });
    }

    const admin = isAdminRole(user.rolNombre);
    const central =
      admin && isFinserPayCentralAlly(user.aliadoAccesoCodigo);
    const seller = admin ? null : await getSellerSessionUser(user);
    const allySalesAdmin = canActAsAllySalesAdmin(user);
    if (admin && !central && !allySalesAdmin) {
      return technicalResponse({ correlationId, code: "ALLY_SALES_ACCESS_INACTIVE",
        error: "Tu aliado y sede deben estar activos para generar una venta", status: 403 });
    }
    if (!canOriginateSolicitud({ central, admin: allySalesAdmin, userId: user.id, seller, viewerAllyId: user.aliadoId })) {
      return technicalResponse({
        correlationId,
        code: "SELLER_SESSION_REQUIRED",
        error: "Selecciona e ingresa con un perfil comercial antes de consultar",
        status: 403,
      });
    }

    const body = (await request.json().catch(() => null)) as EvaluationBody | null;
    if (!body) {
      return technicalResponse({
        correlationId,
        code: "INVALID_REQUEST",
        error: "La solicitud no tiene un formato valido",
        status: 400,
      });
    }

    const platform = normalizeDataCreditoPlatform(body.platform);
    const rawSolicitudId = body.solicitudId;
    const requestedSolicitudId =
      rawSolicitudId === undefined || rawSolicitudId === null || rawSolicitudId === ""
        ? null
        : Number(rawSolicitudId);
    const rawDocumentNumber = String(body.documentNumber || "").trim();
    const documentNumber = normalizeDataCreditoDocument(rawDocumentNumber);
    const firstSurname = normalizeDataCreditoSurname(body.firstSurname);
    const reuseOnly = body.reuseOnly === true;
    financialTermsRefreshRequested = body.refreshFinancialTerms === true;
    if (financialTermsRefreshRequested && (!reuseOnly || !requestedSolicitudId)) {
      return technicalResponse({ correlationId, code: "ASSESSMENT_RECOVERY_NOT_ALLOWED", status: 409,
        error: "La renovación financiera exige una solicitud existente y reutilizar únicamente una consulta vigente" });
    }

    if (!platform) {
      return technicalResponse({
        correlationId,
        code: "INVALID_PLATFORM",
        error: "Selecciona Android o iPhone",
        status: 400,
      });
    }
    if (
      requestedSolicitudId !== null &&
      (!Number.isInteger(requestedSolicitudId) || requestedSolicitudId <= 0)
    ) {
      return technicalResponse({
        correlationId,
        code: "INVALID_SOLICITUD_ID",
        error: "La solicitud que intentas retomar no es valida",
        status: 400,
      });
    }
    if (
      rawDocumentNumber !== documentNumber ||
      !/^\d{3,13}$/.test(documentNumber)
    ) {
      return technicalResponse({
        correlationId,
        code: "INVALID_DOCUMENT",
        error: "La cedula debe tener entre 3 y 13 digitos",
        status: 400,
      });
    }
    if (
      firstSurname.length > 80 ||
      !/^[\p{L}\p{M}]+(?: [\p{L}\p{M}]+)*$/u.test(firstSurname)
    ) {
      return technicalResponse({
        correlationId,
        code: "INVALID_SURNAME",
        error: "Ingresa el primer apellido usando solo letras",
        status: 400,
      });
    }
    if (body.consentAccepted !== true) {
      return technicalResponse({
        correlationId,
        code: "CONSENT_REQUIRED",
        error: "Debes confirmar la autorizacion previa del titular antes de consultar",
        status: 400,
      });
    }

    const provider = getDataCreditoPublicConfig();
    await assertDocumentNotBlacklisted(documentNumber);
    if (!provider.enabled) {
      return technicalResponse({
        correlationId,
        code: "DATACREDITO_DISABLED",
        error: "La evaluacion crediticia no esta habilitada en este ambiente",
        status: 503,
      });
    }
    if (!isDataCreditoAuditConfigured()) {
      return technicalResponse({
        correlationId,
        code: "AUDIT_NOT_CONFIGURED",
        error: "La auditoria segura de la evaluacion aun no esta configurada",
        status: 503,
      });
    }

    const solicitudContext =
      requestedSolicitudId
        ? await getActiveSolicitudCreditContext(requestedSolicitudId, true)
        : null;
    if (requestedSolicitudId && !solicitudContext) {
      return technicalResponse({
        correlationId,
        code: "SOLICITUD_NOT_AUTHORIZED",
        error: "La solicitud que intentas retomar no esta disponible",
        status: 403,
      });
    }
    if (
      requestedSolicitudId &&
      !canOperateSolicitud({
        central,
        admin: allySalesAdmin,
        userId: user.id,
        seller,
        viewerAllyId: user.aliadoId,
        owner: solicitudContext,
      })
    ) {
      return technicalResponse({
        correlationId,
        code: "SOLICITUD_NOT_AUTHORIZED",
        error: "La solicitud que intentas retomar no esta autorizada",
        status: 403,
      });
    }
    if (solicitudContext?.percentageRejected) {
      if (normalizeDataCreditoDocument(solicitudContext.clienteDocumento) !== documentNumber ||
          normalizeDataCreditoSurname(solicitudContext.clientePrimerApellido) !== firstSurname) {
        return technicalResponse({ correlationId, code: "SOLICITUD_IDENTITY_MISMATCH", status: 409,
          error: "La identidad no coincide con la solicitud retomada." });
      }
      return internalRejectionResponse(correlationId);
    }
    const historicalPlatform = String(solicitudContext?.plataforma || "").trim();
    if (
      historicalPlatform &&
      normalizeDataCreditoPlatform(historicalPlatform) !== platform
    ) {
      return technicalResponse({
        correlationId,
        code: "SOLICITUD_PLATAFORMA_DIFERENTE",
        error: "La plataforma consultada no coincide con la solicitud retomada",
        status: 409,
      });
    }
    // Older clients can submit a re-evaluation when resuming. An existing
    // approval belongs to this draft: never replace it with today's policy.
    if (solicitudContext?.dataCreditoAssessmentId) {
      const linked = await getDataCreditoAssessmentById(solicitudContext.dataCreditoAssessmentId);
      if (linked?.status === "APROBADO") {
        const originalScope: DataCreditoAssessmentScope = {
          userId: solicitudContext.usuarioId, sellerId: solicitudContext.vendedorId,
          sedeId: solicitudContext.sedeId, aliadoId: solicitudContext.aliadoId,
        };
        const identity = buildDataCreditoIdentityHashes({ documentNumber, firstSurname });
        if (normalizeDataCreditoDocument(solicitudContext.clienteDocumento) !== documentNumber ||
            linked.documentHash !== identity.documentHash || linked.surnameHash !== identity.surnameHash ||
            linked.platform !== platform || linked.providerEnvironment !== provider.environment ||
            !dataCreditoAssessmentMatchesScope(linked, originalScope)) {
          return technicalResponse({ correlationId, code: "SOLICITUD_IDENTITY_MISMATCH", status: 409,
            error: "La identidad consultada no coincide con la aprobación de esta solicitud" });
        }
        const original = await getApprovedDataCreditoAssessmentForCredit({
          assessmentId: linked.id, solicitudId: solicitudContext.id, documentNumber, firstSurname,
          platform, providerEnvironment: provider.environment, ...originalScope,
        });
        if (!original) return technicalResponse({ correlationId, code: "ASSESSMENT_DRAFT_NOT_AVAILABLE", status: 409,
          error: "La aprobación ya no está disponible para esta solicitud. Actualiza el expediente." });
        return NextResponse.json({ ok: true, reused: true, preserved: true, solicitudId: solicitudContext.id,
          ...serializeDataCreditoAssessment(original), documentNumber, firstSurname,
          identity: await getDataCreditoCustomerIdentityForDisplay(original), correlationId });
      }
    }
    const identityMismatchRecovery = solicitudContext
      ? canRecoverAssessmentIdentityMismatch({
          reuseOnly,
          solicitudId: requestedSolicitudId,
          currentStep: solicitudContext.currentStep,
          storedDocument: solicitudContext.clienteDocumento,
          submittedDocument: documentNumber,
          storedPlatform: solicitudContext.plataforma,
          submittedPlatform: platform,
          assessmentId: solicitudContext.dataCreditoAssessmentId,
          imei: solicitudContext.imei,
          errorCode: solicitudContext.dataCreditoErrorCode,
        })
      : false;
    const pendingAssessmentRecovery = solicitudContext
      ? canRecoverPendingAssessment({
          reuseOnly,
          solicitudId: requestedSolicitudId,
          currentStep: solicitudContext.currentStep,
          storedDocument: solicitudContext.clienteDocumento,
          submittedDocument: documentNumber,
          storedPlatform: solicitudContext.plataforma,
          submittedPlatform: platform,
          assessmentId: solicitudContext.dataCreditoAssessmentId,
          imei: solicitudContext.imei,
          errorCode: solicitudContext.dataCreditoErrorCode,
        })
      : false;
    const financialTermsRecovery = await canRefreshFinancialTerms({
      requested: financialTermsRefreshRequested, reuseOnly, context: solicitudContext,
      documentNumber, firstSurname, platform,
    });
    if (
      solicitudContext &&
      (normalizeDataCreditoDocument(solicitudContext.clienteDocumento) !==
        documentNumber ||
        (!identityMismatchRecovery &&
          normalizeDataCreditoSurname(solicitudContext.clientePrimerApellido) !==
            firstSurname))
    ) {
      return technicalResponse({
        correlationId,
        code: "SOLICITUD_IDENTITY_MISMATCH",
        error: "La identidad validada no coincide con la solicitud retomada",
        status: 409,
      });
    }
    const solicitudOwner = solicitudContext || {
      usuarioId: user.id,
      vendedorId: seller?.id || null,
      sedeId: user.sedeId,
      aliadoId: user.aliadoId || null,
    };
    const scope: DataCreditoAssessmentScope = {
      userId: solicitudOwner.usuarioId,
      sellerId: solicitudOwner.vendedorId,
      sedeId: solicitudOwner.sedeId,
      aliadoId: solicitudOwner.aliadoId,
    };
    const hashes = buildDataCreditoIdentityHashes({ documentNumber, firstSurname });
    // Human-reviewed internal closures retain the provider's NO_EVALUADO
    // response. Resolve the closure before allocating another draft or query.
    if (await findRecentDataCreditoAdministrativeRejection({
      documentHash: hashes.documentHash, providerEnvironment: provider.environment,
    })) return administrativeRejectionResponse(correlationId);
    if ((financialTermsRefreshRequested && !financialTermsRecovery) ||
        (reuseOnly && !identityMismatchRecovery && !pendingAssessmentRecovery && !financialTermsRecovery)) {
      return technicalResponse({
        correlationId,
        code: "ASSESSMENT_RECOVERY_NOT_ALLOWED",
        error: "Esta solicitud no admite recuperación de una consulta vigente",
        status: 409,
      });
    }
    const metadata = extractRequestMetadata(request);
    const consentAt = new Date();

    const assignedPolicy = await getAssignedDataCreditoPolicy(scope.aliadoId);
    if (assignedPolicy.kind !== "READY") {
      const policyError =
        assignedPolicy.kind === "POLICY_INACTIVE"
          ? {
              code: "POLICY_INACTIVE",
              error: "La politica asignada al aliado no esta activa",
            }
          : assignedPolicy.kind === "POLICY_NO_REVISION"
            ? {
                code: "POLICY_NO_REVISION",
                error: "La politica asignada al aliado no tiene una revision vigente",
              }
            : assignedPolicy.kind === "ALLY_NOT_FOUND"
              ? {
                  code: "ALLY_POLICY_NOT_CONFIGURED",
                  error: "El usuario no tiene un aliado valido para evaluar",
                }
              : {
                  code: "POLICY_NOT_ASSIGNED",
                  error: "El aliado no tiene una politica de evaluacion asignada",
                };
      return technicalResponse({
        correlationId,
        ...policyError,
        status: 503,
      });
    }
    const policy = assignedPolicy.policy;
    if (financialTermsRecovery && !hasCurrentCreditOriginationTerms(policy.financialSettings)) {
      return technicalResponse({ correlationId, code: CREDIT_CURRENT_ORIGINATION_TERMS_ERROR_CODE, status: 409,
        error: "El administrador debe actualizar la política del aliado antes de renovar la oferta. No se realizó una nueva consulta." });
    }

    if (
      process.env.NODE_ENV === "production" &&
      !provider.productionReady &&
      !allowsDataCreditoNonProductionProvider()
    ) {
      return technicalResponse({
        correlationId,
        code: "DATACREDITO_NON_PRODUCTION_PROVIDER",
        error: "El ambiente de certificacion no puede autorizar ventas reales",
        status: 503,
      });
    }

    const solicitudReservation = await reserveSolicitudForIdentity({
      percentageIdentity: { aliadoId: scope.aliadoId, documentHash: hashes.documentHash,
        providerEnvironment: provider.environment, actorUserId: user.id },
      solicitudId: requestedSolicitudId,
      usuarioId: solicitudOwner.usuarioId,
      vendedorId: solicitudOwner.vendedorId,
      sedeId: solicitudOwner.sedeId,
      clienteDocumento: documentNumber,
      clientePrimerApellido: firstSurname,
      plataforma: platform,
    });
    if (solicitudReservation.percentageRejected) return internalRejectionResponse(correlationId);
    solicitudId = solicitudReservation.id;
    solicitudOperationLock =
      await tryAcquireSolicitudOperationLock(solicitudReservation.id);
    if (!solicitudOperationLock) {
      const response = technicalResponse({
        correlationId,
        code: "SOLICITUD_OPERATION_IN_PROGRESS",
        error:
          "La solicitud esta siendo actualizada por otra operacion. Intenta nuevamente.",
        status: 409,
        solicitudId: solicitudReservation.id,
      });
      response.headers.set("Retry-After", "2");
      return response;
    }

    const lockedSolicitudContext = await getActiveSolicitudCreditContext(
      solicitudReservation.id
    );
    const lockedOwnerMatches =
      lockedSolicitudContext?.usuarioId === solicitudOwner.usuarioId &&
      lockedSolicitudContext?.vendedorId === solicitudOwner.vendedorId &&
      lockedSolicitudContext?.sedeId === solicitudOwner.sedeId &&
      lockedSolicitudContext?.aliadoId === solicitudOwner.aliadoId;
    if (
      !lockedSolicitudContext ||
      !lockedOwnerMatches ||
      !canOperateSolicitud({
        central,
        admin: allySalesAdmin,
        userId: user.id,
        seller,
        viewerAllyId: user.aliadoId,
        owner: lockedSolicitudContext,
      })
    ) {
      return technicalResponse({
        correlationId,
        code: "SOLICITUD_NOT_AUTHORIZED",
        error: "La solicitud ya no esta disponible para esta consulta",
        status: 403,
      });
    }
    percentageControlled = lockedSolicitudContext.percentageControlled === true;
    const lockedIdentityMismatchRecovery =
      canRecoverAssessmentIdentityMismatch({
        reuseOnly,
        solicitudId: requestedSolicitudId,
        currentStep: lockedSolicitudContext.currentStep,
        storedDocument: lockedSolicitudContext.clienteDocumento,
        submittedDocument: documentNumber,
        storedPlatform: lockedSolicitudContext.plataforma,
        submittedPlatform: platform,
        assessmentId: lockedSolicitudContext.dataCreditoAssessmentId,
        imei: lockedSolicitudContext.imei,
        errorCode: lockedSolicitudContext.dataCreditoErrorCode,
      });
    const lockedPendingAssessmentRecovery = canRecoverPendingAssessment({
      reuseOnly,
      solicitudId: requestedSolicitudId,
      currentStep: lockedSolicitudContext.currentStep,
      storedDocument: lockedSolicitudContext.clienteDocumento,
      submittedDocument: documentNumber,
      storedPlatform: lockedSolicitudContext.plataforma,
      submittedPlatform: platform,
      assessmentId: lockedSolicitudContext.dataCreditoAssessmentId,
      imei: lockedSolicitudContext.imei,
      errorCode: lockedSolicitudContext.dataCreditoErrorCode,
    });
    const lockedFinancialTermsRecovery = await canRefreshFinancialTerms({
      requested: financialTermsRefreshRequested, reuseOnly, context: lockedSolicitudContext,
      documentNumber, firstSurname, platform,
    });
    if ((financialTermsRefreshRequested && !lockedFinancialTermsRecovery) ||
        (reuseOnly && !lockedIdentityMismatchRecovery && !lockedPendingAssessmentRecovery && !lockedFinancialTermsRecovery)) {
      return technicalResponse({
        correlationId,
        code: "ASSESSMENT_RECOVERY_NOT_ALLOWED",
        error: "La solicitud ya no admite recuperación de la consulta vigente",
        status: 409,
      });
    }
    if (
      normalizeDataCreditoDocument(lockedSolicitudContext.clienteDocumento) !==
        documentNumber ||
      (!lockedIdentityMismatchRecovery &&
        normalizeDataCreditoSurname(
          lockedSolicitudContext.clientePrimerApellido
        ) !== firstSurname)
    ) {
      return technicalResponse({
        correlationId,
        code: "SOLICITUD_IDENTITY_MISMATCH",
        error: "La identidad validada ya no coincide con la solicitud",
        status: 409,
      });
    }
    if (
      normalizeDataCreditoPlatform(lockedSolicitudContext.plataforma) !==
      platform
    ) {
      return technicalResponse({
        correlationId,
        code: "SOLICITUD_PLATAFORMA_DIFERENTE",
        error: "La plataforma ya no coincide con la solicitud",
        status: 409,
      });
    }

    await assertDocumentNotBlacklisted(documentNumber);

    // A terminal inquiry for the same CC/provider environment is valid across
    // FINSER PAY. The destination policy is applied again for the current ally.
    // It remains reusable for exactly 15 days, before credential readiness and rate
    // limiting so an outage never causes a duplicate paid query.
    const cached = await reuseDataCreditoAssessment({
      platform,
      ...scope,
      ...hashes,
      correlationId,
      consentAt,
      ...metadata,
      policyVersion: policy.version,
      policyRevisionId: policy.revisionId,
      providerEnvironment: provider.environment,
    });
    if (cached?.kind === "REUSED") {
      if (lockedFinancialTermsRecovery && cached.assessment.status === "APROBADO" &&
          !hasCurrentCreditOriginationTerms(cached.assessment.offer?.financialSettings)) {
        return technicalResponse({ correlationId, code: CREDIT_CURRENT_ORIGINATION_TERMS_ERROR_CODE, status: 409,
          error: "La oferta reutilizada aún conserva condiciones anteriores. No se modificó la solicitud ni se hizo una consulta nueva." });
      }
      await attachDataCreditoToSolicitud({
        percentageControlled,
        solicitudId,
        assessmentId: cached.assessment.id,
        status: cached.assessment.status,
        plataforma: platform,
        clientePrimerApellido: identityMismatchRecovery ? firstSurname : null,
      });
      return NextResponse.json({
        ok: true,
        reused: true,
        solicitudId,
        ...serializeDataCreditoAssessment(cached.assessment), identity: await getDataCreditoCustomerIdentityForDisplay(cached.assessment),
      });
    }
    if (lockedFinancialTermsRecovery) {
      // Preserve the existing assessment link and draft evidence on recovery
      // failure. This branch always ends before any paid provider reservation.
      return technicalResponse({
        correlationId, code: cached ? `ASSESSMENT_${cached.kind}` : "ASSESSMENT_REUSE_NOT_FOUND", status: 409,
        error: cached
          ? "No fue posible reutilizar la consulta vigente. La solicitud se conserva y no se realizó una consulta nueva."
          : "No hay una consulta reutilizable dentro de los 15 días. Se requiere autorización explícita antes de iniciar una consulta nueva; no se hizo ninguna consulta ni cobro.",
      });
    }
    if (cached?.kind === "ALREADY_CONSUMED") {
      return solicitudTechnicalResponse({
        percentageControlled,
        correlationId,
        solicitudId,
        plataforma: platform,
        code: "ASSESSMENT_ALREADY_CONSUMED",
        error:
          "Existe una consulta vigente, pero su oferta ya fue utilizada. No se realizo una nueva consulta a DataCredito.",
        status: 409,
      });
    }
    if (cached?.kind === "IDENTITY_MISMATCH") {
      return solicitudRecoverableResponse({
        percentageControlled,
        correlationId,
        solicitudId,
        plataforma: platform,
        code: "ASSESSMENT_IDENTITY_MISMATCH",
        error:
          "La cedula tiene una consulta vigente, pero el primer apellido no coincide con la identidad consultada.",
        status: 409,
      });
    }
    if (cached?.kind === "REQUIRES_REVIEW") {
      if (await findRecentDataCreditoAdministrativeRejection({
        documentHash: hashes.documentHash, providerEnvironment: provider.environment,
      })) return administrativeRejectionResponse(correlationId);
      return solicitudTechnicalResponse({
        percentageControlled,
        correlationId,
        solicitudId,
        plataforma: platform,
        code: "ASSESSMENT_REQUIRES_REVIEW",
        error:
          "La cedula tiene una consulta vigente con resultado tecnico pendiente de revision. No se realizo una nueva consulta a DataCredito.",
        status: 409,
      });
    }
    if (cached?.kind === "IN_PROGRESS") {
      return solicitudRecoverableResponse({
        percentageControlled,
        correlationId,
        solicitudId,
        plataforma: platform,
        code: "EVALUATION_IN_PROGRESS",
        error: "Ya existe una evaluacion en proceso para esta cedula",
        status: 409,
      });
    }

    if (reuseOnly) {
      return solicitudTechnicalResponse({
        percentageControlled,
        correlationId,
        solicitudId,
        plataforma: platform,
        code: "ASSESSMENT_REUSE_NOT_FOUND",
        error:
          "No se encontró una consulta vigente que coincida con la cédula y el primer apellido. No se realizó una nueva consulta a DataCrédito.",
        status: 409,
      });
    }

    if (!provider.configured) {
      return solicitudTechnicalResponse({
        percentageControlled,
        correlationId,
        solicitudId,
        plataforma: platform,
        code: "DATACREDITO_NOT_CONFIGURED",
        error: "La evaluacion crediticia aun no esta configurada",
        status: 503,
      });
    }
    assertDataCreditoSecureRecordConfigured();

    let reservation;
    try {
      reservation = await reserveDataCreditoAssessment({
        solicitudId,
        percentageControlled,
        platform,
        ...scope,
        ...hashes,
        correlationId,
        consentAt,
        ...metadata,
        policyVersion: policy.version,
        policyRevisionId: policy.revisionId,
        providerEnvironment: provider.environment,
      });
    } catch (error) {
      if (isDataCreditoUniqueViolation(error)) {
        return solicitudRecoverableResponse({
          percentageControlled,
          correlationId,
          solicitudId,
          plataforma: platform,
          code: "EVALUATION_IN_PROGRESS",
          error: "Ya existe una evaluacion en proceso para esta solicitud",
          status: 409,
        });
      }
      throw error;
    }

    if (reservation.kind === "PERCENTAGE_REJECTED") return internalRejectionResponse(correlationId);
    if (reservation.kind === "EARLY_REQUERY_TARGET_MISMATCH") {
      return technicalResponse({
        correlationId,
        code: "EARLY_REQUERY_TARGET_MISMATCH",
        error: "La liberación anticipada de esta cédula está asignada a otra solicitud. Continúa desde esa solicitud autorizada.",
        status: 409,
      });
    }
    if (reservation.kind === "REUSED") {
      await attachDataCreditoToSolicitud({
        percentageControlled,
        solicitudId,
        assessmentId: reservation.assessment.id,
        status: reservation.assessment.status,
        plataforma: platform,
      });
      return NextResponse.json({
        ok: true,
        reused: true,
        solicitudId,
        ...serializeDataCreditoAssessment(reservation.assessment), identity: await getDataCreditoCustomerIdentityForDisplay(reservation.assessment),
      });
    }
    if (reservation.kind === "ALREADY_CONSUMED") {
      return solicitudTechnicalResponse({
        percentageControlled,
        correlationId,
        solicitudId,
        plataforma: platform,
        code: "ASSESSMENT_ALREADY_CONSUMED",
        error:
          "Existe una consulta vigente, pero su oferta ya fue utilizada. No se realizo una nueva consulta a DataCredito.",
        status: 409,
      });
    }
    if (reservation.kind === "IDENTITY_MISMATCH") {
      return solicitudRecoverableResponse({
        percentageControlled,
        correlationId,
        solicitudId,
        plataforma: platform,
        code: "ASSESSMENT_IDENTITY_MISMATCH",
        error:
          "La cedula tiene una consulta vigente, pero el primer apellido no coincide con la identidad consultada.",
        status: 409,
      });
    }
    if (reservation.kind === "REQUIRES_REVIEW") {
      if (await findRecentDataCreditoAdministrativeRejection({
        documentHash: hashes.documentHash, providerEnvironment: provider.environment,
      })) return administrativeRejectionResponse(correlationId);
      return solicitudTechnicalResponse({
        percentageControlled,
        correlationId,
        solicitudId,
        plataforma: platform,
        code: "ASSESSMENT_REQUIRES_REVIEW",
        error:
          "La cedula tiene una consulta vigente con resultado tecnico pendiente de revision. No se realizo una nueva consulta a DataCredito.",
        status: 409,
      });
    }
    if (reservation.kind === "IN_PROGRESS") {
      return solicitudRecoverableResponse({
        percentageControlled,
        correlationId,
        solicitudId,
        plataforma: platform,
        code: "EVALUATION_IN_PROGRESS",
        error: "Ya existe una evaluacion en proceso para esta solicitud",
        status: 409,
      });
    }
    if (reservation.kind === "RATE_LIMITED") {
      return solicitudRecoverableResponse({
        percentageControlled,
        correlationId,
        solicitudId,
        plataforma: platform,
        code: "RATE_LIMITED",
        error: "Se alcanzo el limite temporal de consultas. Intenta mas tarde.",
        status: 429,
      });
    }
    if (reservation.kind === "DAILY_QUOTA_EXHAUSTED") {
      return solicitudRecoverableResponse({
        percentageControlled,
        correlationId,
        solicitudId,
        plataforma: platform,
        code: reservation.scope === "BRANCH"
          ? "BRANCH_DAILY_QUERY_LIMIT_REACHED" : "ALLY_DAILY_QUERY_LIMIT_REACHED",
        error:
          reservation.scope === "BRANCH"
            ? "La sede alcanzó su cupo diario de consultas de crédito. Solicita al administrador revisar la distribución o espera al reinicio del cupo."
            : "El aliado alcanzo su cupo diario de consultas de credito. Intenta de nuevo despues del reinicio del cupo.",
        status: 429,
        dailyQuota: { ...serializeDataCreditoDailyQuota({
          limit: reservation.limit,
          used: reservation.used,
          resetsAt: reservation.resetsAt,
        }), scope: reservation.scope },
      });
    }

    const pending = reservation.assessment;
    if (!pending) {
      throw new Error("No se pudo crear la auditoria de evaluacion");
    }
    pendingAssessmentId = pending.id;
    dailyQuotaReservation = reservation.dailyQuotaReservation;
    await attachDataCreditoToSolicitud({
      percentageControlled,
      solicitudId,
      assessmentId: pending.id,
      status: "PENDING",
      plataforma: platform,
    });

    const pendingSecure = {
      assessmentId: pending.id,
      correlationId,
      envelope: encryptDataCreditoSecureRecord({
        assessmentId: pending.id,
        correlationId,
        documentNumber,
        firstSurname,
        providerPayload: { status: "PENDING" },
      }),
    };
    await storePendingDataCreditoSecureRecord(pendingSecure);

    // Serialize the paid request with blacklist and second-credit authorization
    // changes for this CC. Revalidate after reservation, before provider dispatch.
    // A token refresh can issue two auth requests and two provider requests.
    const operationLock = solicitudOperationLock;
    const providerTimeoutMs = resolveDataCreditoConfig(process.env, correlationId).timeoutMs;
    const result = await prisma.$transaction(async (transaction) => {
      await assertDocumentNotBlacklisted(documentNumber, transaction);
      await assertSecondCreditEligibility(transaction, documentNumber);
      return await queryDataCreditoNaturalPerson({
        documentNumber,
        firstSurname,
        correlationId,
        onProviderDispatch: () => {
          // OAuth is not a credit inquiry. Keep the first dispatch sticky if a
          // later token refresh fails after an initial provider request.
          if (reservation.tracked && providerStartedAt === null) {
            return operationLock.recordInquiryDispatch(pending.id).then(() => { providerStartedAt = Date.now(); });
          }
          providerStartedAt ??= Date.now();
        },
      });
    }, { timeout: providerTimeoutMs * 4 + 5_000 });
    const transactionCode = safeProviderValue(result.transactionCode, 32);
    const providerStatus = safeProviderValue(result.providerStatus, 64);
    const durationMs = safeDuration(result.durationMs);

    const completedSecure = {
      assessmentId: pending.id,
      correlationId,
      envelope: encryptDataCreditoSecureRecord({
        assessmentId: pending.id,
        correlationId,
        documentNumber,
        firstSurname,
        providerPayload: result.providerPayload,
      }),
    };
    // Retain the encrypted provider reply even if a later blacklist check
    // prevents publishing its decision to the sales flow.
    await storePendingDataCreditoSecureRecord(completedSecure);

    const scoredOutcome =
      result.outcome === "SCORE" &&
      Number.isInteger(result.score) &&
      Number(result.score) >= DATACREDITO_MIN_SCORE &&
      Number(result.score) <= DATACREDITO_MAX_SCORE;
    const explicitNoInformation =
      result.outcome === "SIN_INFORMACION" &&
      isDataCreditoNoInformationScore(result.score);
    const assessmentScore = explicitNoInformation
      ? DATACREDITO_NO_INFORMATION_SCORE
      : scoredOutcome
        ? Number(result.score)
        : null;

    if (assessmentScore === null) {
      await failDataCreditoAssessmentWithSecureRecord({
        id: pending.id,
        errorCode: "NO_EVALUABLE_INFORMATION",
        transactionCode,
        providerStatus,
        durationMs,
        secure: completedSecure,
      });
      await attachDataCreditoToSolicitud({
        percentageControlled,
        solicitudId,
        assessmentId: pending.id,
        status: "NO_EVALUADO",
        errorCode: "NO_EVALUABLE_INFORMATION",
        plataforma: platform,
      });
      return technicalResponse({
        correlationId,
        code: "NO_EVALUABLE_INFORMATION",
        error: "La respuesta de DataCrédito no contiene datos válidos suficientes para evaluar esta solicitud. Solicita revisión de la respuesta guardada antes de repetir la consulta.",
        status: 422,
      });
    }

    // Existing policy revisions keep their original bands. A newly valid high
    // score requires a configured band and must not inherit earlier terms.
    if (assessmentScore > DATACREDITO_LEGACY_MAX_SCORE &&
        !resolveDataCreditoPolicyBand(policy, platform, assessmentScore)) {
      await failDataCreditoAssessmentWithSecureRecord({
        id: pending.id,
        errorCode: "POLICY_SCORE_BAND_UNCONFIGURED",
        transactionCode,
        providerStatus,
        durationMs,
        secure: completedSecure,
      });
      await attachDataCreditoToSolicitud({
        percentageControlled,
        solicitudId,
        assessmentId: pending.id,
        status: "NO_EVALUADO",
        errorCode: "POLICY_SCORE_BAND_UNCONFIGURED",
        plataforma: platform,
      });
      return technicalResponse({
        correlationId,
        code: "POLICY_SCORE_BAND_UNCONFIGURED",
        error: "La política vigente no tiene configurada una banda para puntajes de 951 a 1000. Solicita a Administración Central revisar la configuración antes de realizar una nueva consulta.",
        status: 422,
      });
    }

    const riskSummary = buildDataCreditoAdminRiskSummary(
      result.providerPayload
    );
    const telcoDelinquencyInformationAvailable =
      riskSummary?.telcos.available ?? null;
    const telcoDelinquentBalanceCop =
      riskSummary?.telcos.delinquentBalance ?? null;
    const telcoPriorityRuleEnabled =
      policy.priorityRules?.telcoDelinquency.enabled === true;
    const telcoRiskMetricValid =
      typeof telcoDelinquentBalanceCop === "number" &&
      Number.isSafeInteger(telcoDelinquentBalanceCop) &&
      telcoDelinquentBalanceCop >= 0;
    const telcoRiskMetricUnavailable =
      telcoDelinquencyInformationAvailable === null ||
      (telcoDelinquencyInformationAvailable &&
        !telcoRiskMetricValid);
    if (telcoPriorityRuleEnabled && telcoRiskMetricUnavailable) {
      await failDataCreditoAssessmentWithSecureRecord({
        id: pending.id,
        errorCode: "TELCO_RISK_METRIC_UNAVAILABLE",
        transactionCode,
        providerStatus,
        durationMs,
        secure: completedSecure,
      });
      await attachDataCreditoToSolicitud({
        percentageControlled,
        solicitudId,
        assessmentId: pending.id,
        status: "NO_EVALUADO",
        errorCode: "TELCO_RISK_METRIC_UNAVAILABLE",
        plataforma: platform,
      });
      return technicalResponse({
        correlationId,
        code: "TELCO_RISK_METRIC_UNAVAILABLE",
        error:
          "DataCredito no retorno una mora vigente Telcos valida para aplicar la politica.",
        status: 422,
      });
    }
    const telcoRejectionThresholdCop =
      policy.priorityRules?.telcoDelinquency.rejectAboveCopByPlatform?.[
        platform
      ];
    const telcoPriorityRejection =
      telcoPriorityRuleEnabled &&
      telcoDelinquencyInformationAvailable === true &&
      telcoRiskMetricValid &&
      Number.isSafeInteger(telcoRejectionThresholdCop) &&
      telcoRejectionThresholdCop! > 0 &&
      telcoDelinquentBalanceCop! > telcoRejectionThresholdCop!;
    const totalDelinquencyInformationAvailable =
      riskSummary === null
        ? null
        : riskSummary.indicatorValuesHaveInformation === false
          ? false
          : riskSummary.totals !== null
            ? true
            : null;
    const totalDelinquentBalanceCop =
      riskSummary?.totals?.delinquentBalance ?? null;
    const totalPriorityRuleEnabled =
      policy.priorityRules?.totalDelinquency?.enabled === true;
    const totalRiskMetricValid =
      typeof totalDelinquentBalanceCop === "number" &&
      Number.isSafeInteger(totalDelinquentBalanceCop) &&
      totalDelinquentBalanceCop >= 0;
    const totalRiskMetricUnavailable =
      totalDelinquencyInformationAvailable === null ||
      (totalDelinquencyInformationAvailable && !totalRiskMetricValid);
    if (
      totalPriorityRuleEnabled &&
      !telcoPriorityRejection &&
      totalRiskMetricUnavailable
    ) {
      await failDataCreditoAssessmentWithSecureRecord({
        id: pending.id,
        errorCode: "TOTAL_DELINQUENCY_RISK_METRIC_UNAVAILABLE",
        transactionCode,
        providerStatus,
        durationMs,
        secure: completedSecure,
      });
      await attachDataCreditoToSolicitud({
        percentageControlled,
        solicitudId,
        assessmentId: pending.id,
        status: "NO_EVALUADO",
        errorCode: "TOTAL_DELINQUENCY_RISK_METRIC_UNAVAILABLE",
        plataforma: platform,
      });
      return technicalResponse({
        correlationId,
        code: "TOTAL_DELINQUENCY_RISK_METRIC_UNAVAILABLE",
        error:
          "DataCredito no retorno una mora vigente total valida para aplicar la politica.",
        status: 422,
      });
    }
    const resolution = resolveDataCreditoDecision(
      policy,
      platform,
      assessmentScore,
      {
        telcoDelinquentBalanceCop,
        telcoDelinquencyInformationAvailable,
        totalDelinquentBalanceCop,
        totalDelinquencyInformationAvailable,
      }
    );
    if (!resolution) {
      await failDataCreditoAssessmentWithSecureRecord({
        id: pending.id,
        errorCode: "POLICY_NO_MATCH",
        transactionCode,
        providerStatus,
        durationMs,
        secure: completedSecure,
      });
      await attachDataCreditoToSolicitud({
        percentageControlled,
        solicitudId,
        assessmentId: pending.id,
        status: "NO_EVALUADO",
        errorCode: "POLICY_NO_MATCH",
        plataforma: platform,
      });
      return technicalResponse({
        correlationId,
        code: "POLICY_NO_MATCH",
        error: "La politica activa no permite evaluar este puntaje",
        status: 500,
      });
    }

    await assertDocumentNotBlacklisted(documentNumber);
    const completed = await completeDataCreditoAssessmentWithSecureRecord({
      id: pending.id,
      score: assessmentScore,
      decision: resolution.decision,
      offer: resolution.offer,
      transactionCode,
      providerStatus,
      durationMs,
      secure: completedSecure,
    });
    if (!completed) {
      throw new Error("No se pudo finalizar la auditoria de evaluacion");
    }
    await attachDataCreditoToSolicitud({
      percentageControlled,
      solicitudId,
      assessmentId: completed.id,
      status: completed.status,
      plataforma: platform,
    });

    return NextResponse.json({
      ok: true,
      reused: false,
      solicitudId,
      ...serializeDataCreditoAssessment(completed), identity: await getDataCreditoCustomerIdentityForDisplay(completed),
    });
  } catch (error) {
    const blacklistResponse = documentBlacklistErrorResponse(error);
    const code = blacklistResponse
      ? safeProviderValue((error as { code?: unknown }).code, 64) || "DOCUMENT_BLACKLISTED"
      : error instanceof ActiveSolicitudConflictError
        ? error.code
        : error instanceof SecondCreditAuthorizationError
          ? error.code
        : error instanceof SolicitudDataCreditoLinkError
          ? error.code
          : error instanceof DataCreditoError
            ? safeProviderValue(error.code, 64) || "PROVIDER_ERROR"
            : error instanceof DataCreditoStorageConfigurationError
              ? error.code
              : error instanceof DataCreditoSecureRecordConfigurationError
                ? "SECURE_RECORD_NOT_CONFIGURED"
                : error instanceof DataCreditoSecureRecordValidationError
                  ? "PROVIDER_PAYLOAD_INVALID"
                  : "EVALUATION_ERROR";

    if (pendingAssessmentId) {
      const failedAssessmentId = pendingAssessmentId;
      const trackedErrorCode = providerStartedAt !== null
        ? "PROVIDER_OUTCOME_AMBIGUOUS"
        : code;
      if (providerStartedAt === null && dailyQuotaReservation) {
        await failDataCreditoAssessmentBeforeProviderDispatch({
          id: failedAssessmentId,
          errorCode: trackedErrorCode,
          dailyQuotaReservation,
        }).catch(async (compensationError) => {
          console.error("ERROR COMPENSACION CUPO DATACREDITO:", {
            correlationId,
            errorType:
              compensationError instanceof Error
                ? compensationError.name
                : "UnknownError",
          });
          await failDataCreditoAssessment({
            id: failedAssessmentId,
            errorCode: trackedErrorCode,
          }).catch(() => undefined);
        });
      } else {
        await failDataCreditoAssessment({
          id: failedAssessmentId,
          errorCode: trackedErrorCode,
          providerStatus:
            error instanceof DataCreditoError && error.providerHttpStatus
              ? `HTTP ${error.providerHttpStatus}`
              : null,
          durationMs:
            providerStartedAt !== null ? Date.now() - providerStartedAt : null,
        }).catch(() => undefined);
      }
      if (solicitudId) {
        const trackedSolicitudId = solicitudId;
        await attachDataCreditoToSolicitud({
          percentageControlled,
          solicitudId: trackedSolicitudId,
          assessmentId: failedAssessmentId,
          status: "NO_EVALUADO",
          errorCode: trackedErrorCode,
        }).catch(() =>
          markSolicitudDataCreditoTechnicalError({
            percentageControlled,
            solicitudId: trackedSolicitudId,
            errorCode: trackedErrorCode,
          }).catch(() => undefined)
        );
      }
    } else if (solicitudId && !financialTermsRefreshRequested) {
      await markSolicitudDataCreditoTechnicalError({
        percentageControlled,
        solicitudId,
        errorCode: code,
      }).catch(() => undefined);
    }

    if (error instanceof ActiveSolicitudConflictError) {
      return technicalResponse({
        correlationId,
        code: error.code,
        error: error.message,
        status: error.status,
      });
    }
    if (error instanceof SecondCreditAuthorizationError) {
      return technicalResponse({
        correlationId, code: error.code, error: error.message, status: error.status,
      });
    }
    if (error instanceof SolicitudDataCreditoLinkError) {
      return technicalResponse({
        correlationId,
        code: error.code,
        error: error.message,
        status: error.status,
      });
    }
    if (blacklistResponse) return blacklistResponse;

    console.error("ERROR EVALUACION DATACREDITO:", {
      correlationId,
      code,
      errorType: error instanceof Error ? error.name : "UnknownError",
      phase: error instanceof DataCreditoError ? error.phase : null,
      providerDispatched: providerStartedAt !== null,
      providerHttpStatus: error instanceof DataCreditoError ? error.providerHttpStatus : null,
    });

    return technicalResponse({
      correlationId,
      code,
      error: "No fue posible completar la evaluacion crediticia. Intenta nuevamente.",
      status:
        error instanceof DataCreditoError
          ? clientErrorStatus(error)
          : error instanceof DataCreditoStorageConfigurationError
            ? 503
            : error instanceof DataCreditoSecureRecordConfigurationError
              ? 503
              : error instanceof DataCreditoSecureRecordValidationError
                ? 502
            : 500,
    });
  } finally {
    await solicitudOperationLock?.release();
  }
}
