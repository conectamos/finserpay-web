import { enforceDataCreditoCustomerIdentityForVeriff } from "@/lib/datacredito/customer-identity";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { assertDocumentNotBlacklisted } from "@/lib/document-blacklist";
import { documentBlacklistErrorResponse } from "@/lib/document-blacklist-response";
import { getSessionUser } from "@/lib/auth";
import {
  PAYMENT_FREQUENCY_OPTIONS,
  sanitizeText,
  toNumber,
} from "@/lib/credit-factory";
import prisma from "@/lib/prisma";
import {
  createVeriffValidation,
  getVeriffValidationById,
  getReusableVeriffValidationForDraft,
  serializeVeriffValidation,
  updateVeriffValidation,
} from "@/lib/veriff-storage";
import { getSellerSessionUser } from "@/lib/seller-auth";
import { canOperateVeriffDraft } from "@/lib/veriff-access";
import { expireStaleSolicitudes } from "@/lib/solicitudes-storage";
import { tryAcquireSolicitudOperationLock } from "@/lib/firmaseguro-storage";
import { requireDraftImeiConfirmation } from "@/lib/credit-imei-confirmation-storage";
import { ImeiConfirmationError } from "@/lib/credit-imei-confirmation";
import { getDataCreditoPublicConfig } from "@/lib/datacredito";
import { getApprovedDataCreditoAssessmentForCredit } from "@/lib/datacredito/storage";
import {
  extractVeriffSessionId,
  extractVeriffSessionUrl,
  getVeriffPublicSummary,
  isVeriffConfigured,
  redactVeriffPayload,
  veriffCreateSession,
  VeriffApiError,
} from "@/lib/veriff";
import { buildVeriffCompletionUrl } from "@/lib/veriff-callback";
import { getVeriffRetryPolicy } from "@/lib/veriff-retry-policy";
import { isRecoverableVeriffSessionReservation } from "@/lib/veriff-session-recovery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type VeriffCreateBody = {
  captureToken?: string | null;
  clienteDocumento?: string | null;
  clientePrimerApellido?: string | null;
  clientePrimerNombre?: string | null;
  clienteTipoDocumento?: string | null;
  currentValidationId?: number | string | null;
  draftId?: number | string | null;
  regenerate?: boolean | null;
};

type VeriffDraftAccessRow = {
  id: number;
  estado: string;
  usuarioId: number;
  vendedorId: number | null;
  sedeId: number;
  aliadoId: number | null;
  clienteDocumento: string | null;
  currentStep: number;
  payload: unknown;
  withdrawalPending: boolean;
  plataforma: string | null;
};

type DraftPayload = Record<string, unknown>;

function parsePositiveId(value: unknown) {
  const parsed = Math.trunc(toNumber(value));
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function payloadObject(value: unknown): DraftPayload {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as DraftPayload)
    : {};
}

async function readVeriffDraftAccess(draftId: number) {
  await expireStaleSolicitudes();
  const rows = await prisma.$queryRawUnsafe<VeriffDraftAccessRow[]>(
    `
      SELECT d."id", d."estado", d."usuarioId", d."vendedorId", d."sedeId",
        d."clienteDocumento", d."currentStep", d."payload", s."aliadoId",
        (to_jsonb(d)->>'withdrawalRequestedAt' IS NOT NULL) AS "withdrawalPending",
        COALESCE(
          NULLIF(d."plataforma", ''),
          NULLIF(d."payload"->>'plataformaDispositivo', '')
        ) AS "plataforma"
      FROM "CreditoBorrador" d
      LEFT JOIN "Sede" s ON s."id" = d."sedeId"
      WHERE d."id" = $1
        AND d."estado" = 'ABIERTO'
        AND d."creditoId" IS NULL
        AND COALESCE(d."expiresAt", d."createdAt" + INTERVAL '15 days') > CURRENT_TIMESTAMP
      LIMIT 1
    `,
    draftId
  );
  return rows[0] || null;
}

async function validateDraftReadyForVeriff(
  draft: VeriffDraftAccessRow,
  platform: "ANDROID" | "IPHONE"
) {
  if (Number(draft.currentStep || 0) < 4) {
    return {
      ok: false as const,
      code: "VERIFF_STEP_NOT_READY",
      error:
        "Completa primero la información del cliente y del equipo antes de validar la identidad.",
    };
  }

  const payload = payloadObject(draft.payload);
  const imei = sanitizeText(payload.imei || payload.deviceUid).replace(/\D/g, "");
  const equipmentValue = toNumber(payload.valorEquipoTotal);
  const initialPayment = toNumber(payload.cuotaInicial);
  const installmentCount = Math.trunc(toNumber(payload.plazoMeses));
  const paymentFrequency = sanitizeText(payload.frecuenciaPago).toUpperCase();
  const firstPaymentDate = sanitizeText(payload.fechaPrimerPago);
  const equipmentReady = Boolean(
    sanitizeText(payload.equipoMarca) &&
      sanitizeText(payload.equipoModelo) &&
      /^\d{15}$/.test(imei) &&
      equipmentValue > 0 &&
      initialPayment >= 0 &&
      equipmentValue - initialPayment > 0 &&
      installmentCount > 0 &&
      PAYMENT_FREQUENCY_OPTIONS.some(
        (option) => option.value === paymentFrequency
      ) &&
      /^\d{4}-\d{2}-\d{2}$/.test(firstPaymentDate)
  );

  if (!equipmentReady) {
    return {
      ok: false as const,
      code: "VERIFF_EQUIPMENT_NOT_READY",
      error:
        "Completa el equipo, el IMEI y el plan financiero antes de validar la identidad.",
    };
  }

  const dataCreditoConfig = getDataCreditoPublicConfig();
  if (!dataCreditoConfig.enabled) {
    return { ok: true as const };
  }
  const identity = await enforceDataCreditoCustomerIdentityForVeriff(payload, { userId: draft.usuarioId, sellerId: draft.vendedorId, sedeId: draft.sedeId, aliadoId: draft.aliadoId }, draft.id);
  const assessmentMatch = {
    assessmentId: sanitizeText(payload.dataCreditoAssessmentId),
    solicitudId: draft.id,
    documentNumber: String(draft.clienteDocumento || "").replace(/\D/g, ""),
    firstSurname: identity?.querySurname || sanitizeText(payload.clientePrimerApellido),
    platform,
    providerEnvironment: dataCreditoConfig.environment,
    userId: draft.usuarioId,
    sellerId: draft.vendedorId,
    sedeId: draft.sedeId,
    aliadoId: draft.aliadoId,
  };
  const exceptionId = sanitizeText(payload.creditRiskExceptionId);
  const riskAuthorization = exceptionId
    ? await (await import("@/lib/datacredito/risk-exception")).getCreditRiskAuthorizationForDraft({ ...assessmentMatch, solicitudId: draft.id })
    : null;
  const assessment = exceptionId
    ? riskAuthorization?.source === "INTERNAL_EXCEPTION" && riskAuthorization.exceptionId === exceptionId ? riskAuthorization.assessment : null
    : await getApprovedDataCreditoAssessmentForCredit(assessmentMatch);

  if (!assessment) {
    return {
      ok: false as const,
      code: "VERIFF_DATACREDITO_NOT_APPROVED",
      error:
        "La solicitud no tiene una consulta DataCrédito aprobada y vigente para iniciar Veriff.",
    };
  }

  return { ok: true as const, identity };
}

function buildVendorData(params: {
  draftId: number | null;
  sedeId: number;
}) {
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  const draftPart = params.draftId ? `D${params.draftId}` : "SINBORRADOR";
  return `FINSERPAY-${params.sedeId}-${draftPart}-${suffix}`;
}

function veriffErrorResponse(
  error: unknown,
  extra: Record<string, unknown> = {}
) {
  if (error instanceof VeriffApiError) {
    return NextResponse.json(
      {
        ok: false,
        error: error.message,
        remoteStatus: error.status,
        remotePayload: redactVeriffPayload(error.payload),
        ...extra,
      },
      { status: error.status >= 500 ? 502 : error.status }
    );
  }

  const message =
    error instanceof Error
      ? error.message
      : "No se pudo procesar la validacion con Veriff";

  return NextResponse.json(
    { ok: false, error: message, ...extra },
    { status: 500 }
  );
}

function veriffSessionCreationFailureAuditMessage(error: unknown) {
  return error instanceof VeriffApiError
    ? `Veriff session creation failed (${error.status})`
    : "Veriff session creation failed";
}

export async function GET() {
  const user = await getSessionUser();

  if (!user) {
    return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  }

  return NextResponse.json({
    ok: true,
    veriff: getVeriffPublicSummary(),
  });
}

export async function POST(request: Request) {
  let operationLock:
    | Awaited<ReturnType<typeof tryAcquireSolicitudOperationLock>>
    | null = null;

  try {
    const user = await getSessionUser();

    if (!user) {
      return NextResponse.json({ ok: false, error: "No autenticado" }, { status: 401 });
    }

    if (!isVeriffConfigured()) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Veriff no esta configurado. Define VERIFF_BASE_URL, VERIFF_API_KEY y VERIFF_SHARED_SECRET.",
        },
        { status: 503 }
      );
    }

    const sellerSession = await getSellerSessionUser(user);
    const body = (await request.json().catch(() => ({}))) as VeriffCreateBody;
    const draftId = parsePositiveId(body.draftId);

    if (!draftId) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Primero guarda el borrador de la venta antes de crear la validacion Veriff.",
        },
        { status: 400 }
      );
    }

    let draft = await readVeriffDraftAccess(draftId);
    if (!draft || !canOperateVeriffDraft(user, draft, sellerSession)) {
      return NextResponse.json(
        { ok: false, error: "Borrador no encontrado" },
        { status: 404 }
      );
    }

    const requestedDocument = sanitizeText(body.clienteDocumento).replace(/\D/g, "");
    let clienteDocumento = String(draft.clienteDocumento || "").replace(/\D/g, "");
    if (!clienteDocumento || requestedDocument !== clienteDocumento) {
      return NextResponse.json(
        {
          ok: false,
          error: "La cedula no corresponde al borrador autorizado",
        },
        { status: 409 }
      );
    }

    operationLock = await tryAcquireSolicitudOperationLock(draftId);
    if (!operationLock) {
      return NextResponse.json(
        {
          ok: false,
          code: "SOLICITUD_OPERACION_EN_PROCESO",
          error:
            "La solicitud ya se está procesando. Intenta nuevamente en unos segundos.",
          retryable: true,
        },
        { status: 409, headers: { "Retry-After": "2" } }
      );
    }

    draft = await readVeriffDraftAccess(draftId);
    if (!draft || !canOperateVeriffDraft(user, draft, sellerSession)) {
      return NextResponse.json(
        { ok: false, error: "Borrador no encontrado" },
        { status: 404 }
      );
    }

    clienteDocumento = String(draft.clienteDocumento || "").replace(/\D/g, "");
    if (!clienteDocumento || requestedDocument !== clienteDocumento) {
      return NextResponse.json(
        {
          ok: false,
          error: "La cedula no corresponde al borrador autorizado",
        },
        { status: 409 }
      );
    }
    if (draft.withdrawalPending) {
      return NextResponse.json({ ok: false, code: "SOLICITUD_DESISTIMIENTO_PENDIENTE",
        error: "La solicitud está pausada por desistimiento." }, { status: 409 });
    }
    const lockedPlatform = String(draft.plataforma || "").trim().toUpperCase();
    if (await (await import("@/lib/auco/evidence")).isAucoAssigned(draftId)) {
      return NextResponse.json({ ok:false, code:"AUCO_ASSIGNED", error:"Esta solicitud usa AUCO. Actualiza la página para continuar." }, {status:409});
    }
    // A stale tab must not create the first Veriff session while another
    // tab is resuming this draft under the same operation lock.
    if (process.env.AUCO_PRODUCTION_ENABLED === "true" &&
        !await (await import("@/lib/auco/legacy-resume")).hasLegacyActivity(prisma, draftId)) {
      return NextResponse.json({ ok: false, code: "AUCO_RESUME_REQUIRED",
        error: "Vuelve a abrir esta solicitud para continuar con AUCO. Se conserva la consulta de DataCrédito.",
      }, { status: 409 });
    }
    await requireDraftImeiConfirmation(draftId);
    await assertDocumentNotBlacklisted(clienteDocumento);
    if (!["ANDROID", "IPHONE"].includes(lockedPlatform)) {
      return NextResponse.json(
        {
          ok: false,
          code: "SOLICITUD_PLATAFORMA_INVALIDA",
          error: "La plataforma de la solicitud no está definida correctamente.",
        },
        { status: 409 }
      );
    }
    const platform = lockedPlatform === "IPHONE" ? "IPHONE" : "ANDROID";
    const readiness = await validateDraftReadyForVeriff(draft, platform);
    if (!readiness.ok) {
      return NextResponse.json(
        {
          ok: false,
          code: readiness.code,
          error: readiness.error,
        },
        { status: 409 }
      );
    }

    // An advisor tab can still hold the name preceding an analyst correction.
    // The shared operation lock above makes this authoritative payload read safe.
    const draftPayload = payloadObject(draft.payload);
    const fullNameIdentity = "identity" in readiness && readiness.identity?.effective.nameMode === "FULL_NAME_ONLY"
      ? readiness.identity.effective : null;
    const controlledIdentity = fullNameIdentity || (sanitizeText(draftPayload.creditRiskExceptionId) && "identity" in readiness
      ? readiness.identity?.effective : null);
    const correctedIdentity = Number(draftPayload.analystDataRevision) > 0;
    const clientePrimerNombre = controlledIdentity ? controlledIdentity.names : sanitizeText(correctedIdentity
      ? draftPayload.clientePrimerNombre : body.clientePrimerNombre);
    const clientePrimerApellido = controlledIdentity ? controlledIdentity.firstSurname : sanitizeText(correctedIdentity
      ? draftPayload.clientePrimerApellido : body.clientePrimerApellido);
    const clienteNombre = controlledIdentity?.fullName || [clientePrimerNombre, clientePrimerApellido]
      .filter(Boolean)
      .join(" ");
    const clienteApellidosVeriff = sanitizeText(draftPayload.creditRiskExceptionId) && controlledIdentity?.nameMode !== "FULL_NAME_ONLY" && controlledIdentity
      ? [controlledIdentity.firstSurname, controlledIdentity.secondSurname].filter(Boolean).join(" ") : clientePrimerApellido;
    const retryPolicy = await getVeriffRetryPolicy(draftId);

    if (retryPolicy.applicationRejected) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "La solicitud fue rechazada despues de agotar los intentos de validacion de identidad.",
          retryPolicy,
        },
        { status: 409 }
      );
    }

    const regenerate = body.regenerate === true;
    const currentValidationId = parsePositiveId(body.currentValidationId);
    if (regenerate && !currentValidationId) {
      return NextResponse.json(
        {
          ok: false,
          code: "VERIFF_REGENERATION_TARGET_REQUIRED",
          error:
            "Actualiza la validación antes de regenerar el código QR.",
        },
        { status: 409 }
      );
    }

    const reusableValidation = await getReusableVeriffValidationForDraft({
      aliadoId: draft.aliadoId,
      clienteDocumento,
      draftId,
      sedeId: draft.sedeId,
    });

    if (regenerate && currentValidationId) {
      const expectedValidation = await getVeriffValidationById(
        currentValidationId
      );
      const expectedDocument = String(
        expectedValidation?.clienteDocumento || ""
      ).replace(/\D/g, "");
      const latestRows = await prisma.$queryRawUnsafe<Array<{ id: number }>>(
        `
          SELECT validation."id"
          FROM "VeriffIdentityValidation" validation
          WHERE validation."draftId" = $1
            AND validation."creditoId" IS NULL
          ORDER BY validation."id" DESC
          LIMIT 1
        `,
        draftId
      );
      const latestValidationId = Number(latestRows[0]?.id || 0);
      const latestValidation =
        latestValidationId === expectedValidation?.id
          ? expectedValidation
          : latestValidationId
            ? await getVeriffValidationById(latestValidationId)
            : null;
      const recoverableReservation = isRecoverableVeriffSessionReservation({
        draft: {
          aliadoId: draft.aliadoId,
          documentNumber: clienteDocumento,
          id: draft.id,
          sedeId: draft.sedeId,
        },
        validation: latestValidation
          ? {
              aliadoId: latestValidation.aliadoId,
              creditoId: latestValidation.creditoId,
              decidedAt: latestValidation.decidedAt,
              documentNumber: latestValidation.clienteDocumento,
              draftId: latestValidation.draftId,
              sedeId: latestValidation.sedeId,
              sessionId: latestValidation.veriffSessionId,
              status: serializeVeriffValidation(latestValidation)?.status,
            }
          : null,
      })
        ? latestValidation
        : null;
      const expectedSerialized = serializeVeriffValidation(expectedValidation);

      if (
        !expectedValidation ||
        expectedValidation.draftId !== draftId ||
        expectedValidation.creditoId ||
        expectedDocument !== clienteDocumento ||
        (latestValidationId !== currentValidationId && !recoverableReservation) ||
        (reusableValidation && reusableValidation.id !== currentValidationId)
      ) {
        return NextResponse.json(
          {
            ok: false,
            code: "VERIFF_REGENERATION_STALE",
            error:
              "La validación cambió. Actualiza el estado antes de regenerar el código QR.",
            validation: serializeVeriffValidation(latestValidation),
            retryPolicy,
          },
          { status: 409 }
        );
      }

      const technicalRetryStatus = expectedSerialized?.identityDocumentStatus;
      if (
        expectedSerialized?.approved &&
        technicalRetryStatus !== "conflict" &&
        technicalRetryStatus !== "missing"
      ) {
        return NextResponse.json(
          {
            ok: false,
            code: "VERIFF_ALREADY_APPROVED",
            error: "La identidad ya fue aprobada y no requiere otro código QR.",
          },
          { status: 409 }
        );
      }

      if (recoverableReservation) {
        await updateVeriffValidation(recoverableReservation.id, {
          decidedAt: new Date(),
          decision: "ABANDONED",
          lastError: null,
          reason: "Reserva sin sesión reemplazada al regenerar QR",
          reasonCode: "ORPHANED_SESSION_RESERVATION",
          status: "ABANDONED",
        });
      }

      if (reusableValidation) {
        await updateVeriffValidation(reusableValidation.id, {
          decidedAt: new Date(),
          decision: "ABANDONED",
          lastError: null,
          reason: "Código QR regenerado por el asesor",
          reasonCode: "QR_REGENERATED",
          status: "ABANDONED",
        });
      }
    } else if (reusableValidation) {
      return NextResponse.json({
        ok: true,
        retryPolicy,
        reused: true,
        validation: serializeVeriffValidation(reusableValidation),
        veriff: getVeriffPublicSummary(),
      });
    }

    const vendorData = buildVendorData({
      draftId,
      sedeId: draft.sedeId,
    });
    const endUserId = randomUUID();
    const validationReservation = await createVeriffValidation({
      aliadoId: draft.aliadoId,
      captureToken: sanitizeText(body.captureToken) || null,
      clienteDocumento,
      clienteNombre,
      draftId,
      endUserId,
      requestPayload: {
        clienteDocumento,
        clienteNombre,
        draftId,
        flow: "veriff-qr",
      },
      sedeId: draft.sedeId,
      usuarioId: draft.usuarioId,
      vendedorId: draft.vendedorId,
      vendorData,
    });

    const validation = validationReservation.row;

    if (!validation) {
      return NextResponse.json(
        {
          ok: false,
          code: "VERIFF_DRAFT_UNAVAILABLE",
          error:
            "La solicitud ya no está disponible para iniciar otra validación facial.",
        },
        { status: 409 }
      );
    }

    if (!validationReservation.created) {
      const serializedValidation = serializeVeriffValidation(validation);

      if (serializedValidation?.sessionUrl) {
        return NextResponse.json({
          ok: true,
          retryPolicy,
          reused: true,
          validation: serializedValidation,
          veriff: getVeriffPublicSummary(),
        });
      }

      return NextResponse.json(
        {
          ok: false,
          code: "VERIFF_SESSION_PREPARING",
          error:
            "Ya se está preparando una validación facial para esta solicitud. Intenta nuevamente en unos segundos.",
          retryable: true,
          retryPolicy,
          validation: serializedValidation,
        },
        { status: 409 }
      );
    }

    let createPayload: Record<string, unknown>;
    try {
      createPayload = await veriffCreateSession({
        callbackUrl: buildVeriffCompletionUrl(request),
        documentNumber: clienteDocumento,
        // Missing provider type remains missing in identity; capture uses the CC query context.
        documentType: fullNameIdentity ? (fullNameIdentity.documentType || "CEDULA_DE_CIUDADANIA") : sanitizeText(correctedIdentity
          ? draftPayload.clienteTipoDocumento : body.clienteTipoDocumento),
        endUserId,
        firstName: clientePrimerNombre,
        lastName: clienteApellidosVeriff,
        vendorData,
      });
    } catch (error) {
      let failedValidation = validation;
      try {
        failedValidation =
          (await updateVeriffValidation(validation.id, {
            lastError: veriffSessionCreationFailureAuditMessage(error),
            status: "ERROR",
          })) || validation;
      } catch {
        // Preserve the provider failure when the audit update is unavailable.
      }

      return veriffErrorResponse(error, {
        retryPolicy,
        validation: serializeVeriffValidation(failedValidation),
        veriff: getVeriffPublicSummary(),
      });
    }
    const sessionId = extractVeriffSessionId(createPayload);
    const sessionUrl = extractVeriffSessionUrl(createPayload);

    if (!sessionId || !sessionUrl) {
      const failedValidation =
        (await updateVeriffValidation(validation.id, {
          createPayload,
          lastError: "Veriff no retorno session id o URL",
          status: "ERROR",
        })) || validation;
      return NextResponse.json(
        {
          ok: false,
          error: "Veriff no retorno session id o URL",
          retryPolicy,
          validation: serializeVeriffValidation(failedValidation),
          veriff: getVeriffPublicSummary(),
        },
        { status: 502 }
      );
    }

    const row = await updateVeriffValidation(validation.id, {
      createPayload,
      status: "CREATED",
      veriffSessionId: sessionId,
    });

    return NextResponse.json({
      retryPolicy,
      ok: true,
      validation: serializeVeriffValidation(row),
      veriff: getVeriffPublicSummary(),
    });
  } catch (error) {
    if (error instanceof ImeiConfirmationError) return NextResponse.json({ ok: false, code: error.code, error: error.message }, { status: error.status });
    if (error instanceof Error && /^DATACREDITO_IDENTITY_[A-Z_]+$/.test(error.message)) {
      return NextResponse.json(
        {
          ok: false,
          code: error.message,
          error: "Guarda y verifica la identidad de DataCrédito antes de iniciar Veriff.",
        },
        { status: 409 }
      );
    }
    const blacklistResponse = documentBlacklistErrorResponse(error);
    if (blacklistResponse) return blacklistResponse;
    return veriffErrorResponse(error);
  } finally {
    await operationLock?.release();
  }
}
