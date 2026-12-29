import { enforceDataCreditoCustomerIdentity } from "@/lib/datacredito/customer-identity";
import { NextResponse } from "next/server";
import { assertDocumentNotBlacklisted } from "@/lib/document-blacklist";
import { documentBlacklistErrorResponse } from "@/lib/document-blacklist-response";
import { getSessionUser } from "@/lib/auth";
import { SecondCreditAuthorizationError } from "@/lib/second-credit-authorization-core";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import { sanitizeSearch, sanitizeText } from "@/lib/credit-factory";
import { composeCreditClientName } from "@/lib/credit-client-name";
import {
  assertCompleteCreditClientStep,
  CreditClientStepValidationError,
  requiresCreditClientStepValidation,
} from "@/lib/credit-client-step";
import prisma from "@/lib/prisma";
import { isAdminRole, isSellerRole } from "@/lib/roles";
import { getSellerSessionUser } from "@/lib/seller-auth";
import {
  canOperateSolicitud,
  canActAsAllySalesAdmin,
  canOriginateSolicitud,
  isDirectSalesProfile,
} from "@/lib/solicitud-operation-access";
import { SolicitudCanonicalMutationError } from "@/lib/solicitudes";
import { ensureFirmaSeguroSchema } from "@/lib/firmaseguro-storage";
import { ensureVeriffSchema } from "@/lib/veriff-storage";
import { hasCurrentContractImeiConfirmation, ImeiConfirmationError, validateCreditImeiConfirmation } from "@/lib/credit-imei-confirmation";
import {
  ActiveSolicitudConflictError,
  desistSolicitud,
  desistSolicitudAsCentralAdmin,
  expireStaleSolicitudes,
  getActiveSolicitudCreditContext,
  saveSolicitudDraft,
  SolicitudWithdrawalError,
} from "@/lib/solicitudes-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_DRAFT_PAYLOAD_BYTES = 12_000_000;
const DRAFT_REQUIRES_DATACREDITO_CODE =
  "SOLICITUD_REQUIERE_CONSULTA_DATACREDITO";
const PRUNED_DRAFT_MEDIA_FIELDS = new Set([
  "contratoFirmaDataUrl",
  "firmaDataUrl",
  "contratoVideoAprobacionDataUrl",
]);
// Remove the whole list in one operation, without rebuilding the JSON for each photo.
const DRAFT_WITHOUT_PHOTOS_SQL = `d."payload" - ARRAY[
  'iphoneSelfieCedulaDataUrl', 'fotoEntregaDataUrl', 'fotoRemisionDataUrl',
  'contratoSelfieDataUrl', 'contratoFotoDataUrl',
  'contratoCedulaFrenteDataUrl', 'cedulaFrenteDataUrl',
  'contratoCedulaRespaldoDataUrl', 'cedulaRespaldoDataUrl'
]::text[]`;

type DraftPayload = Record<string, unknown>;
type SaveDraftBody = {
  id?: unknown;
  currentStep?: unknown;
  payload?: unknown;
  payloadScope?: unknown;
  estado?: unknown;
  action?: unknown;
  creditoId?: unknown;
};

type DraftRow = {
  id: number;
  estado: string;
  usuarioId: number;
  vendedorId: number | null;
  sedeId: number;
  currentStep: number;
  clienteNombre: string | null;
  clienteDocumento: string | null;
  clienteTelefono: string | null;
  imei: string | null;
  plataforma: string | null;
  dataCreditoAssessmentId: string | null;
  veriffValidationId: number | null;
  firmaProcessUuid: string | null;
  firmaDraftPayload: unknown;
  payload: unknown;
  createdAt: Date | string;
  updatedAt: Date | string;
  closedAt: Date | string | null;
  usuarioNombre: string | null;
  usuarioLogin: string | null;
  vendedorNombre: string | null;
  vendedorDocumento: string | null;
  sedeNombre: string | null;
};

function parsePositiveId(value: unknown) {
  const parsed = Number(value || 0);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function clampStep(value: unknown) {
  const parsed = Math.trunc(Number(value || 1));
  return Math.max(1, Math.min(5, Number.isFinite(parsed) ? parsed : 1));
}

function parseTake(value: unknown) {
  const parsed = Math.trunc(Number(value || 12));
  return Math.max(1, Math.min(30, Number.isFinite(parsed) ? parsed : 12));
}

function toLimitedText(value: unknown, maxLength = 180) {
  const text = sanitizeText(value).slice(0, maxLength);
  return text || null;
}

function toDateIso(value: Date | string | null) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function pruneDraftPayload(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(pruneDraftPayload);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !PRUNED_DRAFT_MEDIA_FIELDS.has(key))
      .map(([key, item]) => [key, pruneDraftPayload(item)])
  );
}

function normalizePayload(value: unknown): DraftPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const json = JSON.stringify(pruneDraftPayload(value));
  if (Buffer.byteLength(json, "utf8") > MAX_DRAFT_PAYLOAD_BYTES) {
    throw new Error("Las evidencias del borrador son demasiado grandes para guardarlas automaticamente");
  }
  const payload = JSON.parse(json) as DraftPayload;
  // El enrolamiento iPhone es controlado exclusivamente por la revisión
  // autoritativa del analista; nunca se acepta desde el navegador del asesor.
  delete payload.iphoneEnrolamientoVerificado;
  delete payload.iphoneEnrolamientoConfirmadoAt;
  delete payload.iphoneEnrollmentReview;
  delete payload.iphoneEnrollmentReviewId;
  return payload;
}

function extractDraftFields(payload: DraftPayload) {
  const firstName = toLimitedText(payload.clientePrimerNombre, 90);
  const lastName = toLimitedText(payload.clientePrimerApellido, 90);
  const secondSurname = toLimitedText(payload.clienteSegundoApellido, 90);
  return {
    clienteNombre:
      toLimitedText(payload.clienteNombre, 180) ||
      composeCreditClientName({
        firstNames: firstName,
        firstSurname: lastName,
        secondSurname,
      }) ||
      null,
    clienteDocumento: toLimitedText(payload.clienteDocumento, 60),
    clienteTelefono: toLimitedText(payload.clienteTelefono, 60),
    imei: toLimitedText(payload.imei, 60),
  };
}

function serializeDraft(row: DraftRow) {
  const payload =
    row.payload && typeof row.payload === "object" && !Array.isArray(row.payload)
      ? (row.payload as DraftPayload)
      : {};
  const canonicalAssessmentId = String(row.dataCreditoAssessmentId || "").trim();
  const canonicalPlatform = String(row.plataforma || "").trim().toUpperCase();
  const canonicalVeriffValidationId = Number(row.veriffValidationId || 0);
  const payloadStep = clampStep(payload.wizardStep);
  // Signing enables the next button. Only an explicit saved navigation enters
  // delivery; a webhook must not move the advisor away from identity/signature.
  const firmaStep = row.firmaProcessUuid ? 4 : 1;
  const canonicalStep = Math.max(clampStep(row.currentStep), payloadStep, firmaStep);
  const imeiConfirmationReady = hasCurrentContractImeiConfirmation({
    imei: row.imei, payload,
    currentProcess: row.firmaProcessUuid ? { processUuid: row.firmaProcessUuid, draftPayload: row.firmaDraftPayload } : null,
  });
  const confirmedStep = imeiConfirmationReady ? canonicalStep : Math.min(canonicalStep, 2);
  const serializedPayload: DraftPayload = {
    ...payload,
    wizardStep: confirmedStep,
    imeiConfirmationRequired: !imeiConfirmationReady,
    ...(canonicalAssessmentId
      ? { dataCreditoAssessmentId: canonicalAssessmentId }
      : {}),
    ...(canonicalPlatform === "ANDROID" || canonicalPlatform === "IPHONE"
      ? { plataformaDispositivo: canonicalPlatform }
      : {}),
    ...(Number.isInteger(canonicalVeriffValidationId) &&
    canonicalVeriffValidationId > 0
      ? { veriffValidationId: canonicalVeriffValidationId }
      : {}),
  };

  return {
    id: row.id,
    estado: row.estado,
    currentStep: confirmedStep,
    clienteNombre: row.clienteNombre,
    clienteDocumento: row.clienteDocumento,
    clienteTelefono: row.clienteTelefono,
    imei: row.imei,
    payload: serializedPayload,
    createdAt: toDateIso(row.createdAt),
    updatedAt: toDateIso(row.updatedAt),
    closedAt: toDateIso(row.closedAt),
    usuario: {
      id: row.usuarioId,
      nombre: row.usuarioNombre || "Usuario",
      usuario: row.usuarioLogin || "",
    },
    vendedor: row.vendedorId
      ? {
          id: row.vendedorId,
          nombre: row.vendedorNombre || "Asesor",
          documento: row.vendedorDocumento,
        }
      : null,
    sede: { id: row.sedeId, nombre: row.sedeNombre || "Sede" },
  };
}

async function getAccess() {
  const user = await getSessionUser();
  if (!user) return null;
  const admin = isAdminRole(user.rolNombre);
  const seller = admin ? null : await getSellerSessionUser(user);
  return {
    user,
    admin,
    central: admin && isFinserPayCentralAlly(user.aliadoAccesoCodigo),
    seller,
  };
}

function addReadScope(
  where: string[],
  values: unknown[],
  access: NonNullable<Awaited<ReturnType<typeof getAccess>>>
) {
  if (access.central) return;
  if (access.admin) {
    values.push(access.user.aliadoAccesoId || -1);
    where.push(`s."aliadoId" = $${values.length}`);
    return;
  }
  values.push(access.user.aliadoId || -1);
  where.push(`s."aliadoId" = $${values.length}`);
  values.push(access.seller?.id || -1);
  where.push(`d."vendedorId" = $${values.length}`);
}

async function readDrafts(
  whereSql: string,
  values: unknown[],
  take: number,
  includeEvidence: boolean
) {
  const payload = includeEvidence ? `d."payload"` : DRAFT_WITHOUT_PHOTOS_SQL;
  return prisma.$queryRawUnsafe<DraftRow[]>(
    `
      SELECT d."id", d."estado", d."usuarioId", d."vendedorId", d."sedeId",
        d."currentStep", d."clienteNombre", d."clienteDocumento",
        d."clienteTelefono", d."imei", d."plataforma", d."dataCreditoAssessmentId",
        latest_veriff."id" AS "veriffValidationId",
        latest_firma."processUuid" AS "firmaProcessUuid",
        jsonb_build_object(
          'imei', latest_firma."draftPayload"->'imei',
          'deviceUid', latest_firma."draftPayload"->'deviceUid',
          'imeiConfirmation', latest_firma."draftPayload"->'imeiConfirmation'
        ) AS "firmaDraftPayload",
        ${payload} AS "payload",
        d."createdAt", d."updatedAt", d."closedAt",
        u."nombre" AS "usuarioNombre", u."usuario" AS "usuarioLogin",
        v."nombre" AS "vendedorNombre", v."documento" AS "vendedorDocumento",
        s."nombre" AS "sedeNombre"
      FROM "CreditoBorrador" d
      LEFT JOIN "Usuario" u ON u."id" = d."usuarioId"
      LEFT JOIN "Vendedor" v ON v."id" = d."vendedorId"
      LEFT JOIN "Sede" s ON s."id" = d."sedeId"
      LEFT JOIN LATERAL (
        SELECT validation."id"
        FROM "VeriffIdentityValidation" validation
        WHERE validation."draftId" = d."id"
        ORDER BY validation."id" DESC
        LIMIT 1
      ) latest_veriff ON TRUE
      LEFT JOIN LATERAL (
        SELECT process."processUuid", process."draftPayload"
        FROM "FirmaSeguroProcess" process
        WHERE process."draftId" = d."id"
          AND process."supersededAt" IS NULL
        ORDER BY process."createdAt" DESC, process."id" DESC
        LIMIT 1
      ) latest_firma ON TRUE
      WHERE ${whereSql}
      ORDER BY d."updatedAt" DESC
      LIMIT $${values.length + 1}
    `,
    ...values,
    take
  );
}

export async function GET(req: Request) {
  try {
    const access = await getAccess();
    if (!access) return NextResponse.json({ code: "AUTH_REQUIRED", error: "No autenticado" },
      { status: 401, headers: { "Cache-Control": "private, no-store" } });
    if (!access.admin && !access.seller && access.user.activo === true && access.user.sedeAccesoActiva === true &&
        access.user.aliadoAccesoActivo === true && access.user.rolNombre.trim() && isSellerRole(access.user.rolNombre)) {
      return NextResponse.json(
        { code: "SELLER_SESSION_REQUIRED", error: "Confirma nuevamente tu PIN para recuperar la sesión comercial y continuar con esta solicitud." },
        { status: 403, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    if (!access.admin && !isDirectSalesProfile(access.seller?.tipoPerfil)) {
      return NextResponse.json(
        { error: "Solo el perfil comercial titular o un administrador autorizado puede consultar solicitudes" },
        { status: 403 }
      );
    }
    const params = new URL(req.url).searchParams;
    const analystDataOnly = params.get("datosAnalista") === "1";
    if (!analystDataOnly) {
      await Promise.all([
        expireStaleSolicitudes(),
        ensureVeriffSchema(),
        ensureFirmaSeguroSchema(),
      ]);
    }
    const id = parsePositiveId(params.get("id"));
    if (analystDataOnly && !id) {
      return NextResponse.json({ error: "Solicitud inválida" }, { status: 400 });
    }
    const search = sanitizeSearch(params.get("search"));
    const take = parseTake(params.get("take"));
    const where = [`d."estado" = 'ABIERTO'`];
    const values: unknown[] = [];
    addReadScope(where, values, access);

    if (id) {
      values.push(id);
      where.push(`d."id" = $${values.length}`);
      if (analystDataOnly) {
        where.push(`d."creditoId" IS NULL`);
        where.push(`COALESCE(d."expiresAt", d."createdAt" + INTERVAL '15 days') > CURRENT_TIMESTAMP`);
        // Materialize just the scoped, photo-free row so polling eight fields
        // doesn't repeatedly decompress the same multi-megabyte draft.
        const rows = await prisma.$queryRawUnsafe<{
          id: number; clienteDocumento: string | null; payload: DraftPayload;
        }[]>(`
          WITH scoped AS MATERIALIZED (
            SELECT d."id", d."clienteDocumento",
              CASE WHEN jsonb_typeof(d."payload") = 'object'
                THEN ${DRAFT_WITHOUT_PHOTOS_SQL} ELSE '{}'::jsonb END AS "payload"
            FROM "CreditoBorrador" d
            LEFT JOIN "Sede" s ON s."id" = d."sedeId"
            WHERE ${where.join(" AND ")}
            LIMIT 1
          )
          SELECT d."id", d."clienteDocumento",
            jsonb_build_object(
              'analystDataRevision', COALESCE(d."payload"->'analystDataRevision', '0'::jsonb),
              'analystDataCorrection', d."payload"->'analystDataCorrection',
              'firmaSeguroClientCorrectionPending', d."payload"->'firmaSeguroClientCorrectionPending',
              'firmaSeguroClientCorrectionId', d."payload"->'firmaSeguroClientCorrectionId',
              'analystFinancialRevision', COALESCE(d."payload"->'analystFinancialRevision', '0'::jsonb),
              'analystFinancialCorrection', d."payload"->'analystFinancialCorrection',
              'analystEvidenceRevision', COALESCE(d."payload"->'analystEvidenceRevision', '0'::jsonb),
              'analystEvidenceCorrection', d."payload"->'analystEvidenceCorrection'
            ) AS "payload"
          FROM scoped d
        `, ...values);
        if (!rows[0]) {
          return NextResponse.json({ error: "Borrador no encontrado" }, { status: 404 });
        }
        if (rows[0].clienteDocumento) {
          await assertDocumentNotBlacklisted(rows[0].clienteDocumento);
        }
        return NextResponse.json(
          { ok: true, item: { id: rows[0].id, payload: rows[0].payload } },
          { headers: { "Cache-Control": "no-store, private" } },
        );
      }
      const rows = await readDrafts(where.join(" AND "), values, 1, true);
      if (!rows[0]) {
        return NextResponse.json({ error: "Borrador no encontrado" }, { status: 404 });
      }
      if (rows[0].clienteDocumento) {
        await assertDocumentNotBlacklisted(rows[0].clienteDocumento);
      }
      return NextResponse.json({ ok: true, item: serializeDraft(rows[0]) });
    }

    if (!search) {
      return NextResponse.json({
        ok: true,
        scope: access.central ? "global" : access.admin ? "aliado" : "sede",
        search,
        items: [],
      });
    }
    values.push(`%${search}%`);
    const index = values.length;
    where.push(`(
      d."clienteNombre" ILIKE $${index} OR d."clienteDocumento" ILIKE $${index}
      OR d."clienteTelefono" ILIKE $${index} OR d."imei" ILIKE $${index}
    )`);
    const rows = await readDrafts(where.join(" AND "), values, take, false);
    return NextResponse.json({
      ok: true,
      scope: access.central ? "global" : access.admin ? "aliado" : "sede",
      search,
      items: rows.map(serializeDraft),
    });
  } catch (error) {
    if (error instanceof ImeiConfirmationError) return NextResponse.json({ ok: false, code: error.code, error: error.message }, { status: error.status });
    const blacklistResponse = documentBlacklistErrorResponse(error);
    if (blacklistResponse) return blacklistResponse;
    console.error("ERROR LISTANDO BORRADORES:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "No se pudieron cargar los borradores" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const access = await getAccess();
    if (!access) return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    if (!access.central && !access.admin && !access.seller) {
      return NextResponse.json(
        { code: "SELLER_SESSION_REQUIRED", error: "Confirma nuevamente tu PIN para recuperar la sesión comercial y continuar con los datos de esta solicitud." },
        { status: 403, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    if (!canOriginateSolicitud({
      central: access.central, admin: canActAsAllySalesAdmin(access.user), userId: access.user.id,
      viewerAllyId: access.user.aliadoId, seller: access.seller,
    })) {
      return NextResponse.json(
        { error: "Solo el titular comercial o el administrador central puede guardar esta solicitud" },
        { status: 403 }
      );
    }
    await Promise.all([
      expireStaleSolicitudes(),
      ensureVeriffSchema(),
      ensureFirmaSeguroSchema(),
    ]);
    const body = (await req.json().catch(() => ({}))) as SaveDraftBody;
    const payload = normalizePayload(body.payload);
    const payloadScope =
      sanitizeText(body.payloadScope).toUpperCase() === "DELIVERY_EVIDENCE"
        ? "DELIVERY_EVIDENCE"
        : "FULL";
    if (payloadScope === "FULL" && clampStep(body.currentStep) >= 3) {
      // A malformed submitted identifier must not fall back to a previously
      // confirmed IMEI. Partial drafts in Cliente/Equipo remain saveable.
      for (const field of ["imei", "deviceUid"]) {
        if (Object.prototype.hasOwnProperty.call(payload, field)) {
          validateCreditImeiConfirmation(payload[field], payload[field]);
        }
      }
    }
    let fields = extractDraftFields(payload);
    const draftId = parsePositiveId(body.id);
    const existingDraft = draftId
      ? await getActiveSolicitudCreditContext(draftId)
      : null;
    const canOperateExistingDraft =
      !draftId ||
      canOperateSolicitud({
        central: access.central,
        admin: canActAsAllySalesAdmin(access.user), userId: access.user.id,
        seller: access.seller,
        viewerAllyId: access.user.aliadoId,
        owner: existingDraft,
      });
    if (!canOperateExistingDraft) {
      return NextResponse.json({ error: "Solicitud no autorizada" }, { status: 403 });
    }
    if (fields.clienteDocumento) {
      await assertDocumentNotBlacklisted(fields.clienteDocumento);
    }
    if (existingDraft?.clienteDocumento) {
      await assertDocumentNotBlacklisted(existingDraft.clienteDocumento);
    }
    const owner = existingDraft || {
      usuarioId: access.user.id,
      vendedorId: access.seller?.id || null,
      sedeId: access.user.sedeId,
    };
    const signed = draftId ? await prisma.$queryRawUnsafe<Array<{ signed: boolean }>>('SELECT EXISTS (SELECT 1 FROM "FirmaSeguroProcess" WHERE "draftId" = $1 AND "completedAt" IS NOT NULL) AS "signed"', draftId) : [];
    if (draftId && !signed[0]?.signed && await (await import("@/lib/auco/evidence")).aucoPhase(draftId,prisma) === "SIGNED") {
      signed[0] = { signed:true };
    }
    // The linked assessment belongs to the draft, including older browser
    // snapshots that omit its ID. A delivery scope is not a signing authority.
    if (!payload.dataCreditoAssessmentId && existingDraft?.dataCreditoAssessmentId) {
      payload.dataCreditoAssessmentId = existingDraft.dataCreditoAssessmentId;
    }
    // Risk authority is linked by the server, never by a browser payload.
    delete payload.creditAuthorization;
    delete payload.manualSaleAuthorizationId;
    delete payload.creditAuthorizationKind;
    if (existingDraft?.manualSaleAuthorizationId) {
      payload.manualSaleAuthorizationId = existingDraft.manualSaleAuthorizationId;
      payload.creditRiskExceptionId = existingDraft.manualSaleAuthorizationId;
      payload.creditAuthorizationSource = "INTERNAL_EXCEPTION";
      payload.creditAuthorizationKind = "MANUAL_SALE";
    } else if (existingDraft?.creditRiskExceptionId) {
      payload.creditRiskExceptionId = existingDraft.creditRiskExceptionId;
      payload.creditAuthorizationSource = "INTERNAL_EXCEPTION";
    } else {
      delete payload.creditRiskExceptionId;
      delete payload.creditAuthorizationSource;
    }
    const recoveredIdentity = !signed[0]?.signed
      ? await enforceDataCreditoCustomerIdentity(payload, { userId: owner.usuarioId, sellerId: owner.vendedorId, sedeId: owner.sedeId, aliadoId: existingDraft?.aliadoId ?? access.user.aliadoId ?? null }, true, { userId: access.user.id, sellerId: access.seller?.id || null }, draftId || undefined)
      : null;
    if (requiresCreditClientStepValidation({
      action: body.action,
      currentStep: clampStep(body.currentStep),
      storedStep: existingDraft?.currentStep,
      payload,
      payloadScope: signed[0]?.signed ? payloadScope : "FULL",
    })) {
      if (!signed[0]?.signed && !recoveredIdentity) {
        throw new Error("DATACREDITO_IDENTITY_UNAUTHORIZED");
      }
      assertCompleteCreditClientStep(payload,
        recoveredIdentity?.effective.nameMode === "FULL_NAME_ONLY"
          ? recoveredIdentity.effective.fullName
          : undefined);
    }
    fields = extractDraftFields(payload);
    const saved = await saveSolicitudDraft({
      verifiedDataCreditoFirstSurname: recoveredIdentity?.effective.firstSurname,
      id: draftId,
      usuarioId: owner.usuarioId,
      vendedorId: owner.vendedorId,
      sedeId: owner.sedeId,
      currentStep: clampStep(body.currentStep),
      clienteNombre: fields.clienteNombre,
      clienteDocumento: fields.clienteDocumento,
      clienteTelefono: fields.clienteTelefono,
      imei: fields.imei,
      plataforma: sanitizeText(payload.plataformaDispositivo),
      dataCreditoAssessmentId: sanitizeText(payload.dataCreditoAssessmentId),
      payload,
      payloadScope,
    });
    const rows = await readDrafts(`d."id" = $1`, [saved.id], 1, true);
    if (!rows[0]) throw new Error("No se pudo leer el borrador guardado");
    return NextResponse.json({ ok: true, item: serializeDraft(rows[0]) });
  } catch (error) {
    if (error instanceof ImeiConfirmationError) return NextResponse.json({ ok: false, code: error.code, error: error.message }, { status: error.status });
    const blacklistResponse = documentBlacklistErrorResponse(error);
    if (blacklistResponse) return blacklistResponse;
    if (error instanceof CreditClientStepValidationError) {
      return NextResponse.json({
        code: error.code,
        error: error.message,
        errors: error.errors,
        firstInvalidField: error.firstInvalidField,
      }, { status: error.status });
    }
    if (
      error instanceof Error &&
      error.message === DRAFT_REQUIRES_DATACREDITO_CODE
    ) {
      return NextResponse.json(
        {
          error:
            "La solicitud se crea únicamente después de iniciar la consulta de DataCrédito.",
          code: DRAFT_REQUIRES_DATACREDITO_CODE,
        },
        { status: 409 }
      );
    }
    if (
      error instanceof ActiveSolicitudConflictError ||
      error instanceof SolicitudCanonicalMutationError ||
      error instanceof SolicitudWithdrawalError
    ) {
      return NextResponse.json(
        {
          error: error.message,
          code: error.code,
          ...(error instanceof ActiveSolicitudConflictError &&
          error.resumeSolicitudId
            ? { resumeSolicitudId: error.resumeSolicitudId }
            : {}),
        },
        { status: error.status }
      );
    }
    if (error instanceof Error && error.message.startsWith("DATACREDITO_IDENTITY_")) {
      const messages: Record<string, string> = {
        DATACREDITO_IDENTITY_UNAUTHORIZED: "La consulta de DataCrédito no está aprobada o no corresponde a esta solicitud. Retoma la solicitud vinculada a la consulta.",
        DATACREDITO_IDENTITY_SOURCE_UNAVAILABLE: "No se pudo recuperar la respuesta guardada de DataCrédito. Reintenta el guardado sin realizar otra consulta.",
        DATACREDITO_IDENTITY_DOCUMENT_MISMATCH: "La cédula de la solicitud no coincide con la consulta de DataCrédito vinculada.",
        DATACREDITO_IDENTITY_LOCKED_FIELDS: "La cédula, el tipo de documento o un dato de identidad bloqueado no coincide con la consulta vinculada.",
        DATACREDITO_IDENTITY_INCOMPLETE: "Faltan datos de identidad para esta operación. Los datos ausentes requieren revisión autorizada.",
        DATACREDITO_IDENTITY_INVALID_NAMES: "Revisa los nombres y el segundo apellido: contienen caracteres o una longitud no admitidos.",
        DATACREDITO_IDENTITY_SAVE_CORRECTION_FIRST: "Guarda la corrección de identidad antes de continuar.",
      };
      console.warn("SOLICITUD_IDENTITY_SAVE_BLOCKED", { code: error.message });
      return NextResponse.json({ code: error.message, error: messages[error.message] || "No se pudo validar la identidad vinculada a la solicitud." }, { status: 409 });
    }
    if (error instanceof SecondCreditAuthorizationError) {
      return NextResponse.json({ code: error.code, error: error.message }, { status: error.status });
    }
    console.error("ERROR GUARDANDO BORRADOR:", error);
    const forbidden = error instanceof Error && error.message === "SOLICITUD_NO_AUTORIZADA";
    return NextResponse.json(
      { error: forbidden ? "Solicitud no autorizada" : "No se pudo guardar el borrador" },
      { status: forbidden ? 403 : 500 }
    );
  }
}

export async function PATCH(req: Request) {
  try {
    const access = await getAccess();
    if (!access) return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    if (!access.admin && !access.seller) {
      return NextResponse.json(
        { error: "Debes abrir primero el perfil del vendedor" },
        { status: 403 }
      );
    }
    await expireStaleSolicitudes();
    const body = (await req.json().catch(() => ({}))) as SaveDraftBody;
    const id = parsePositiveId(body.id);
    if (!id) return NextResponse.json({ error: "Borrador invalido" }, { status: 400 });

    if (sanitizeText(body.action).toUpperCase() === "DESISTIR") {
      if (access.central) {
        const result = await desistSolicitudAsCentralAdmin({
          solicitudId: id,
          userId: access.user.id,
        });
        return NextResponse.json(
          {
            ok: result.changed,
            identityReleased: result.identityReleased,
          },
          { status: result.changed ? 200 : 409 }
        );
      }
      if (
        !canOriginateSolicitud({
          central: false, admin: canActAsAllySalesAdmin(access.user), userId: access.user.id,
          viewerAllyId: access.user.aliadoId, seller: access.seller,
        })
      ) {
        return NextResponse.json({ error: "Accion no autorizada" }, { status: 403 });
      }
      const result = await desistSolicitud({
        solicitudId: id,
        userId: access.user.id,
        sellerId: access.seller?.id || null,
        aliadoId: access.user.aliadoId || -1,
      });
      return NextResponse.json(
        {
          ok: result.changed,
          identityReleased: result.identityReleased,
        },
        { status: result.changed ? 200 : 409 }
      );
    }

    return NextResponse.json(
      {
        error: "La solicitud solo se finaliza al crear el credito de forma atomica.",
        code: "SOLICITUD_FINALIZACION_ATOMICA_REQUERIDA",
      },
      { status: 405 }
    );
  } catch (error) {
    if (error instanceof SecondCreditAuthorizationError) {
      return NextResponse.json({ code: error.code, error: error.message }, { status: error.status });
    }
    if (error instanceof SolicitudWithdrawalError) {
      return NextResponse.json({ code: error.code, error: error.message }, { status: error.status });
    }
    console.error("ERROR ACTUALIZANDO BORRADOR:", error);
    return NextResponse.json({ error: "No se pudo actualizar el borrador" }, { status: 500 });
  }
}
