import "server-only";

import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { lockSolicitudOperationMutation } from "@/lib/firmaseguro-storage";
import { ensureSolicitudSchema, lockSolicitudIdentityMutation } from "@/lib/solicitudes-storage";
import {
  ensureDataCreditoSchema, hmacDataCreditoValue, isDataCreditoAuditConfigured, normalizeDataCreditoSurname,
  type DataCreditoAssessmentRow,
} from "./storage";
import { earlyRequerySchemaReady, type EarlyRequeryAuthorizationRow } from "./early-requery-storage";

type Database = Pick<Prisma.TransactionClient, "$queryRawUnsafe" | "$executeRawUnsafe">;
type LookupInput = { documentNumber: unknown; providerEnvironment: string; actorUserId: number };
type AuthorizeInput = LookupInput & {
  assessmentId: unknown; reason: unknown; riskAcknowledged: unknown; mutationId: unknown;
};
type Assessment = DataCreditoAssessmentRow & { percentageSolicitudId: number | null };
type Draft = {
  id: number; estado: string; closedReason: string | null; currentStep: number;
  linkedAssessmentId: string | null; linked: boolean; documentMatches: boolean; platform: string;
  userId: number; sellerId: number | null; sedeId: number; aliadoId: number | null;
  createdAt: Date; expiresAt: Date; protected: boolean;
  status: string | null; errorCode: string | null;
  payloadOrigin: string | null; payloadStatus: string | null; payloadErrorCode: string | null;
  payloadDocumentMatches: boolean; payloadPlatform: string | null; firstSurname: string | null;
  supersededBySolicitudId: string | null; supersededByUserId: string | null;
  supersededBySellerId: string | null; supersededSellerKnown: boolean; supersededReason: string | null;
  priorInquiry: boolean;
  percentageControlled: boolean; percentageDecision: string | null; percentageResult: string | null;
  percentageAssessmentId: string | null; percentageAuthorizationSourceId: number | null;
  percentageReason: string | null; percentageAttemptFinal: boolean; percentageOwnerMatches: boolean;
};

export type EarlyRequeryCandidate = {
  assessmentId: string;
  documentLabel: string;
  eligible: boolean;
  eligibilityMessage: string;
  expiresAt: string;
  requiresNewSolicitud: boolean;
  authorization: null | {
    status: "AVAILABLE" | "USED" | "EXPIRED";
    authorizedAt: string;
    expiresAt: string;
    targetSolicitudId: number | null;
  };
  draftId: number | null;
};

export class EarlyRequeryError extends Error {
  constructor(readonly code: string, readonly status: number, message: string) {
    super(message);
    this.name = "EarlyRequeryError";
  }
}

function fail(code: string, status: number, message: string): never {
  throw new EarlyRequeryError(code, status, message);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CLOSED_REASONS = new Set(["DESISTIDA", "DESISTIDO", "RECHAZADA", "RECHAZADO"]);
const RELEASED_CLOSED_REASONS = new Set(["DESISTIDA", "DESISTIDO", "EXPIRADA_15_DIAS", "EXPIRADA"]);
const REVIEW_ERROR = "ASSESSMENT_REQUIRES_REVIEW";

function scope(input: LookupInput) {
  if (typeof input.documentNumber !== "string" || !/^\d{3,13}$/.test(input.documentNumber.trim())) {
    fail("INVALID_DOCUMENT", 400, "Ingresa una cédula exacta de 3 a 13 dígitos.");
  }
  if (!Number.isSafeInteger(input.actorUserId) || input.actorUserId <= 0 || input.actorUserId > 2_147_483_647) {
    fail("CENTRAL_ADMIN_REQUIRED", 403, "Solo Administración Central puede autorizar una consulta anticipada.");
  }
  if (!isDataCreditoAuditConfigured()) fail("SCHEMA_NOT_READY", 503, "La auditoría de consultas no está disponible.");
  const documentNumber = input.documentNumber.trim();
  return {
    documentNumber,
    documentHash: hmacDataCreditoValue("document", documentNumber),
    providerEnvironment: input.providerEnvironment,
    actorUserId: input.actorUserId,
  };
}

type Scope = ReturnType<typeof scope>;

async function requireCentral(db: Database, actorId: number, lock = false) {
  const rows = await db.$queryRawUnsafe<Array<{ id: number }>>(`
    SELECT u.id FROM "Usuario" u JOIN "Rol" r ON r.id=u."rolId"
    JOIN "Sede" s ON s.id=u."sedeId" JOIN "Aliado" a ON a.id=s."aliadoId"
    WHERE u.id=$1 AND u.activo=TRUE AND s.activa=TRUE AND a.activo=TRUE
      AND UPPER(r.nombre)='ADMIN' AND UPPER(a.codigo)='FINSERPAY'
    ${lock ? "FOR SHARE OF u,r,s,a" : ""}`, actorId);
  if (rows.length !== 1) fail("CENTRAL_ADMIN_REQUIRED", 403, "Solo Administración Central puede autorizar una consulta anticipada.");
}

async function requireSchema() {
  await Promise.all([ensureDataCreditoSchema(), ensureSolicitudSchema()]);
  if (!await earlyRequerySchemaReady(prisma)) fail("SCHEMA_NOT_READY", 503, "El registro de liberaciones anticipadas aún no está habilitado.");
}

function rootEligible(root: Assessment) {
  if (root.providerStatus !== "ACCEPTED") return false;
  if (root.status === "NO_EVALUADO") {
    const retryableResult =
      (root.errorCode === "NO_EVALUABLE_INFORMATION" && [null, "-", "TX-", "01", "07"].includes(root.transactionCode)) ||
      (root.errorCode === "POLICY_SCORE_BAND_UNCONFIGURED" && root.transactionCode === "01");
    return retryableResult &&
      root.score === null && root.decision === null && root.offer === null && root.durationMs !== null && root.durationMs >= 0;
  }
  return ["APROBADO", "RECHAZADO"].includes(root.status) && root.transactionCode === "01" &&
    root.errorCode === null && root.score !== null && root.decision === root.status && root.offer !== null;
}

function protectedAssessment(row: Assessment) {
  return row.status === "PENDING" || row.claimedAt !== null || row.claimTokenHash !== null ||
    row.claimExpiresAt !== null || row.consumedAt !== null || row.creditId !== null;
}

async function loadAssessmentState(db: Database, input: Scope, lock = false) {
  const [time] = await db.$queryRawUnsafe<Array<{ now: Date }>>(`SELECT date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC') AS now`);
  const assessments = await db.$queryRawUnsafe<Assessment[]>(`
    SELECT a.* FROM "DataCreditoAssessment" a
    WHERE a."documentHash"=$1 AND a."providerEnvironment"=$2
      AND (a."retainedUntil">CURRENT_TIMESTAMP OR a.status='PENDING')
    ORDER BY a."createdAt" DESC,a.id DESC ${lock ? "FOR UPDATE" : ""}`,
    input.documentHash, input.providerEnvironment);
  const root = assessments.find(a => a.reusedFromAssessmentId === null);
  if (!root) return null;
  // A root and every reuse share one paid response. Never retire a later root.
  const family = assessments.filter(a => a.id === root.id || a.reusedFromAssessmentId === root.id);
  const familyIds = JSON.stringify(family.map(a => a.id));
  const sourceDraftIds = JSON.stringify(family.flatMap(a => a.percentageSolicitudId === null ? [] : [a.percentageSolicitudId]));
  const drafts = await db.$queryRawUnsafe<Draft[]>(`
    SELECT d.id,d.estado,d."closedReason",d."currentStep",
      COALESCE(d."dataCreditoAssessmentId"::text,NULLIF(d.payload->>'dataCreditoAssessmentId','')) AS "linkedAssessmentId",
      (d."dataCreditoAssessmentId"::text IN (SELECT jsonb_array_elements_text($2::jsonb))
        OR d.payload->>'dataCreditoAssessmentId' IN (SELECT jsonb_array_elements_text($2::jsonb))
        OR d.id::text IN (SELECT jsonb_array_elements_text($3::jsonb))) IS TRUE AS linked,
      regexp_replace(COALESCE(d."clienteDocumento",''),'[^0-9]','','g')=$1 AS "documentMatches",
      UPPER(COALESCE(NULLIF(d.plataforma,''),NULLIF(d.payload->>'plataformaDispositivo',''))) AS platform,
      d."usuarioId" AS "userId",d."vendedorId" AS "sellerId",d."sedeId",s."aliadoId",
      d."createdAt",d."dataCreditoStatus" AS status,d."dataCreditoErrorCode" AS "errorCode",
      d.payload->>'solicitudOrigen' AS "payloadOrigin",d.payload->>'dataCreditoStatus' AS "payloadStatus",
      d.payload->>'dataCreditoErrorCode' AS "payloadErrorCode",d.payload->>'clientePrimerApellido' AS "firstSurname",
      UPPER(NULLIF(d.payload->>'plataformaDispositivo','')) AS "payloadPlatform",
      regexp_replace(COALESCE(d.payload->>'clienteDocumento',''),'[^0-9]','','g')=$1 AS "payloadDocumentMatches",
      d.payload->>'supersededBySolicitudId' AS "supersededBySolicitudId",
      d.payload->>'supersededByUserId' AS "supersededByUserId",d.payload->>'supersededBySellerId' AS "supersededBySellerId",
      COALESCE(d.payload ? 'supersededBySellerId',false) AS "supersededSellerKnown",
      d.payload->>'supersededReason' AS "supersededReason",
      COALESCE(d."expiresAt",d."createdAt"+interval '15 days') AS "expiresAt",
      (d."creditoId" IS NOT NULL OR d."creditRiskExceptionId" IS NOT NULL
        OR NULLIF(to_jsonb(d)->>'manualSaleAuthorizationId','') IS NOT NULL
        OR NULLIF(to_jsonb(d)->>'withdrawalRequestedAt','') IS NOT NULL
        OR NULLIF(to_jsonb(d)->>'identitySigningReachedAt','') IS NOT NULL
        OR NULLIF(btrim(COALESCE(d.imei,'')),'') IS NOT NULL
        OR NULLIF(btrim(d.payload->>'imei'),'') IS NOT NULL
        OR NULLIF(btrim(d.payload->>'deviceUid'),'') IS NOT NULL
        OR NULLIF(d.payload->>'administrativeRejectionId','') IS NOT NULL
        OR NULLIF(d.payload->>'veriffValidationId','') IS NOT NULL
        OR NULLIF(d.payload->>'creditRiskExceptionId','') IS NOT NULL OR NULLIF(d.payload->>'manualSaleAuthorizationId','') IS NOT NULL
        OR d.payload->>'creditAuthorizationSource'='INTERNAL_EXCEPTION'
        OR d.payload->>'contratoAceptado'='true' OR d.payload->>'pagareAceptado'='true' OR d.payload->>'cartaAceptada'='true'
        OR EXISTS (SELECT 1 FROM unnest(ARRAY['firmaSeguroDraftFolio','firmaSeguroReissueProcessUuid','financialTermsSeal',
          'contratoSelfieDataUrl','contratoCedulaFrenteDataUrl','contratoCedulaRespaldoDataUrl','iphoneSelfieCedulaDataUrl',
          'contratoFotoDataUrl','cedulaFrenteDataUrl','cedulaRespaldoDataUrl','fotoEntregaDataUrl','fotoRemisionDataUrl']) AS evidence(key)
          WHERE NULLIF(btrim(d.payload->>evidence.key),'') IS NOT NULL)
        OR COALESCE(d.payload->>'wizardStep','1')<>'1'
        OR (d."dataCreditoAssessmentId" IS NOT NULL AND NULLIF(d.payload->>'dataCreditoAssessmentId','') IS NOT NULL
          AND d."dataCreditoAssessmentId"::text<>d.payload->>'dataCreditoAssessmentId')) IS TRUE AS protected,
      (EXISTS(SELECT 1 FROM "DataCreditoAssessment" a WHERE a."percentageSolicitudId"=d.id)
        OR EXISTS(SELECT 1 FROM "DataCreditoPercentageAttempt" attempt WHERE attempt."solicitudId"=d.id)
        OR EXISTS(SELECT 1 FROM "DataCreditoPercentageAuthorization" grant_record WHERE grant_record."targetSolicitudId"=d.id)) AS "priorInquiry",
      COALESCE(d."percentageContext"->>'active'='true',false) AS "percentageControlled",
      p.decision AS "percentageDecision",p.result AS "percentageResult",p.reason AS "percentageReason",p."assessmentId"::text AS "percentageAssessmentId",
      p."authorizationSourceSolicitudId" AS "percentageAuthorizationSourceId",
      (p."allyId"=s."aliadoId" AND p."sedeId"=d."sedeId" AND p."userId"=d."usuarioId"
        AND p."sellerId" IS NOT DISTINCT FROM d."vendedorId" AND p.environment=$4 AND p."documentHash"=$5) IS TRUE AS "percentageOwnerMatches",
      (EXISTS(SELECT 1 FROM "DataCreditoPercentageAttempt" t WHERE t."solicitudId"=d.id
        AND t."assessmentId"=p."assessmentId" AND t.result=p.result AND t.result IN ('NO_EVALUADO','APROBADO','RECHAZADO'))
        AND NOT EXISTS(SELECT 1 FROM "DataCreditoPercentageAttempt" t WHERE t."solicitudId"=d.id AND t.result='PENDING')) AS "percentageAttemptFinal"
    FROM "CreditoBorrador" d JOIN "Sede" s ON s.id=d."sedeId"
    LEFT JOIN "DataCreditoPercentageDecision" p ON p."solicitudId"=d.id
    WHERE d."dataCreditoAssessmentId"::text IN (SELECT jsonb_array_elements_text($2::jsonb))
      OR d.payload->>'dataCreditoAssessmentId' IN (SELECT jsonb_array_elements_text($2::jsonb))
      OR d.id::text IN (SELECT jsonb_array_elements_text($3::jsonb))
      OR (d.estado='ABIERTO' AND (COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>CURRENT_TIMESTAMP
        OR NULLIF(to_jsonb(d)->>'identitySigningReachedAt','') IS NOT NULL OR NULLIF(to_jsonb(d)->>'withdrawalRequestedAt','') IS NOT NULL)
        AND regexp_replace(COALESCE(d."clienteDocumento",''),'[^0-9]','','g')=$1)
    ORDER BY d.id ${lock ? "FOR UPDATE OF d" : ""}`, input.documentNumber, familyIds, sourceDraftIds, input.providerEnvironment, input.documentHash);
  const [authorization] = await db.$queryRawUnsafe<EarlyRequeryAuthorizationRow[]>(`
    SELECT * FROM "DataCreditoEarlyRequeryAuthorization" WHERE "documentHash"=$1 AND "providerEnvironment"=$2
      AND ("assessmentId"=$3::uuid OR "authorizedAt">$4::timestamp-interval '15 days')
    ORDER BY "authorizedAt" DESC LIMIT 1 ${lock ? "FOR UPDATE" : ""}`,
    input.documentHash, input.providerEnvironment, root.id, time.now);
  const [competing] = await db.$queryRawUnsafe<Array<{ blocked: boolean }>>(`
    SELECT (
      EXISTS (SELECT 1 FROM "DataCreditoAdminAccessAudit" a WHERE a."assessmentId"::text IN (SELECT jsonb_array_elements_text($1::jsonb))
        AND a.action IN ('ADMIN_REJECT_NO_EVALUABLE','OPS_TX06_RETRY_AUTHORIZED','OPS_AMBIGUOUS_RETRY_AUTHORIZED',
          'OPS_NO_EVALUABLE_RETRY_AUTH','OPS_IDENTITY_REQUERY_AUTHORIZED','OPS_RETRY_AUTHORIZED'))
      OR EXISTS (SELECT 1 FROM "CreditRiskException" r WHERE r."assessmentId"::text IN (SELECT jsonb_array_elements_text($1::jsonb))
        OR r."solicitudId"::text IN (SELECT jsonb_array_elements_text($3::jsonb)))
      OR EXISTS (SELECT 1 FROM "ManualSaleAuthorization" m WHERE m."rootAssessmentId"=$2::uuid
        OR m."assessmentId"::text IN (SELECT jsonb_array_elements_text($1::jsonb))
        OR m."solicitudId"::text IN (SELECT jsonb_array_elements_text($3::jsonb)))
      OR EXISTS (SELECT 1 FROM "FirmaSeguroProcess" f WHERE f."draftId"::text IN (SELECT jsonb_array_elements_text($3::jsonb)))
      OR EXISTS (SELECT 1 FROM "VeriffIdentityValidation" v WHERE v."draftId"::text IN (SELECT jsonb_array_elements_text($3::jsonb)))
    ) AS blocked`, familyIds, root.id, JSON.stringify(drafts.map(d => d.id)));
  const [tables] = await db.$queryRawUnsafe<Array<{ aucoExists: boolean; paidCaseExists: boolean; dispatchExists: boolean }>>(`
    SELECT to_regclass('"AucoFactoryProcess"') IS NOT NULL AS "aucoExists",
      to_regclass('"PaidCreditCaseAuthorization"') IS NOT NULL AS "paidCaseExists",
      to_regclass('"FirmaSeguroDraftDispatch"') IS NOT NULL AS "dispatchExists"`);
  const draftIds = JSON.stringify(drafts.map(d => d.id));
  // A READY AUCO assignment is initialized at draft creation. Once identity or
  // signature work has started, the entire family must stay authoritative.
  const [auco] = tables?.aucoExists ? await db.$queryRawUnsafe<Array<{ blocked: boolean }>>(`
    SELECT EXISTS (SELECT 1 FROM "AucoFactoryProcess" a WHERE a."draftId"::text IN (SELECT jsonb_array_elements_text($1::jsonb))
      AND (a.state<>'READY' OR a.revision<>0 OR a."faceHash" IS NOT NULL OR a."docHash" IS NOT NULL
        OR NULLIF(to_jsonb(a)->>'ticketHash','') IS NOT NULL OR NULLIF(to_jsonb(a)->>'mobileHash','') IS NOT NULL
        OR NULLIF(to_jsonb(a)->>'sealed','') IS NOT NULL)) AS blocked`, draftIds) : [];
  const [paidCase] = tables?.paidCaseExists ? await db.$queryRawUnsafe<Array<{ blocked: boolean }>>(`
    SELECT EXISTS (SELECT 1 FROM "PaidCreditCaseAuthorization" a WHERE a."rootAssessmentId"=$1::uuid
      OR a."assessmentId"::text IN (SELECT jsonb_array_elements_text($2::jsonb))
      OR a."solicitudId"::text IN (SELECT jsonb_array_elements_text($3::jsonb))) AS blocked`, root.id, familyIds, draftIds) : [];
  const [dispatch] = tables?.dispatchExists ? await db.$queryRawUnsafe<Array<{ blocked: boolean }>>(`
    SELECT EXISTS (SELECT 1 FROM "FirmaSeguroDraftDispatch" f WHERE f."draftId"::text IN (SELECT jsonb_array_elements_text($1::jsonb))) AS blocked`, draftIds) : [];
  // The normal resume path also considers an earlier, non-released closed
  // request a blocker. Do not authorize a replacement that cannot be resumed.
  const [closedBlocker] = drafts.some(d => !d.linked) ? await db.$queryRawUnsafe<Array<{ blocked: boolean }>>(`
    SELECT EXISTS(SELECT 1 FROM "CreditoBorrador" d WHERE d.estado='CERRADO' AND d."creditoId" IS NULL
      AND regexp_replace(COALESCE(d."clienteDocumento",''),'[^0-9]','','g')=$1
      AND (d."dataCreditoAssessmentId" IS NOT NULL OR UPPER(COALESCE(d.payload->>'solicitudOrigen',''))='DATACREDITO'
        OR NULLIF(d.payload->>'dataCreditoStatus','') IS NOT NULL OR NULLIF(d.payload->>'dataCreditoAssessmentId','') IS NOT NULL)
      AND COALESCE(d."closedReason",'') NOT IN ('DESISTIDA','DESISTIDO','EXPIRADA_15_DIAS','EXPIRADA','DUPLICADA')) AS blocked`, input.documentNumber) : [];
  return { now: time.now, root, family, assessments, drafts, authorization: authorization ?? null,
    competing: competing?.blocked !== false || auco?.blocked === true || paidCase?.blocked === true || dispatch?.blocked === true,
    replacementBlocked: closedBlocker?.blocked === true };
}

type State = NonNullable<Awaited<ReturnType<typeof loadAssessmentState>>>;

function sameAssessmentOwner(draft: Draft, assessment: Assessment) {
  return draft.documentMatches && draft.platform === assessment.platform && draft.userId === assessment.userId &&
    draft.sellerId === assessment.sellerId && draft.sedeId === assessment.sedeId && draft.aliadoId === assessment.aliadoId;
}

function duplicatePointsToTarget(source: Draft, target: Draft) {
  return source.supersededReason === "SAME_OWNER_LOWER_PRIORITY" && source.supersededBySolicitudId === String(target.id) &&
    source.supersededByUserId === String(target.userId) && source.supersededSellerKnown &&
    source.supersededBySellerId === (target.sellerId === null ? null : String(target.sellerId));
}

function isNewerDraft(target: Draft, source: Draft) {
  // Solicitudes canonicalization orders equally advanced drafts by creation, then id.
  return target.createdAt > source.createdAt || (target.createdAt.getTime() === source.createdAt.getTime() && target.id > source.id);
}

function isUnqueriedReplacement(target: Draft, root: Assessment, family: Assessment[], now: Date) {
  const surname = normalizeDataCreditoSurname(target.firstSurname);
  return root.status === "NO_EVALUADO" && target.estado === "ABIERTO" && target.currentStep === 1 && target.expiresAt > now &&
    target.createdAt >= root.createdAt && !target.linked && !target.protected && target.linkedAssessmentId === null && !target.priorInquiry &&
    target.status === "NO_EVALUADO" && target.errorCode === REVIEW_ERROR && target.payloadOrigin === "DATACREDITO" &&
    target.payloadStatus === "NO_EVALUADO" && target.payloadErrorCode === REVIEW_ERROR && target.payloadDocumentMatches &&
    target.payloadPlatform === target.platform && surname.length <= 80 && /^[\p{L}\p{M}]+(?: [\p{L}\p{M}]+)*$/u.test(surname) &&
    family.some(assessment => sameAssessmentOwner(target, assessment));
}

function replacementPercentageEligible(target: Draft) {
  if (target.percentageAuthorizationSourceId !== null || target.percentageAssessmentId !== null || target.priorInquiry) return false;
  if (!target.percentageControlled) return target.percentageDecision === null;
  return target.percentageOwnerMatches && target.percentageDecision === "WAITING" &&
    ((target.percentageResult === "NO_EVALUADO" && target.percentageReason === REVIEW_ERROR) ||
      (target.percentageResult === null && target.percentageReason === null));
}

function candidate(state: State): EarlyRequeryCandidate {
  const { now, root, family, assessments, drafts, authorization } = state;
  const linked = drafts.filter(d => d.linked);
  const unlinked = drafts.filter(d => !d.linked);
  const open = drafts.filter(d => d.estado === "ABIERTO");
  const target = open.length === 1 ? open[0] : null;
  const result: EarlyRequeryCandidate = {
    assessmentId: authorization?.assessmentId ?? root.id, documentLabel: `•••• ${root.documentLast4}`,
    expiresAt: (authorization?.originalExpiresAt ?? root.expiresAt).toISOString(),
    eligible: false, eligibilityMessage: "",
    requiresNewSolicitud: authorization ? authorization.targetSolicitudId === null : !target,
    draftId: authorization ? authorization.targetSolicitudId ?? authorization.consumedSolicitudId : target?.id ?? linked.at(-1)?.id ?? null,
    authorization: authorization ? {
      status: authorization.consumedAt ? "USED" : authorization.expiresAt > now ? "AVAILABLE" : "EXPIRED",
      authorizedAt: authorization.authorizedAt.toISOString(), expiresAt: authorization.expiresAt.toISOString(),
      targetSolicitudId: authorization.targetSolicitudId,
    } : null,
  };
  if (authorization) return { ...result, eligibilityMessage: "Ya existe una liberación anticipada para esta cédula en el período autorizado de 15 días." };
  if (root.expiresAt <= now || root.retainedUntil <= now) return { ...result, eligibilityMessage: "La consulta ya venció. Puede iniciarse una consulta normal si la solicitud cumple los controles vigentes." };
  if (!rootEligible(root)) return { ...result, eligibilityMessage: "La respuesta vigente no cumple las condiciones para una liberación anticipada individual." };
  if (family.some(protectedAssessment) || assessments.some(a => a.status === "PENDING" ||
      (!family.includes(a) && a.expiresAt > now && (protectedAssessment(a) || ["APROBADO", "RECHAZADO"].includes(a.status) || a.durationMs !== null)))) {
    return { ...result, eligibilityMessage: "Existe una evaluación, aprobación utilizada, crédito u otra operación vigente para esta cédula." };
  }
  if (open.length > 1) return { ...result, eligibilityMessage: "Hay más de una solicitud abierta para esta cédula. Debe resolverse el trámite duplicado antes de liberar la consulta." };
  if (state.competing || drafts.some(d => d.protected || d.currentStep !== 1)) {
    return { ...result, eligibilityMessage: "Una solicitud relacionada tiene validaciones, autorizaciones o avances que impiden liberar la consulta de forma segura." };
  }
  if (!linked.length) return { ...result, eligibilityMessage: "No se pudo verificar la solicitud histórica que originó la consulta." };

  // A seller can start a new canonical request after the old one was released.
  // Its review error did not dispatch a query. Retain the closed evidence and
  // bind the grant to this existing open request; do not create or reopen one.
  const replacement = target !== null && !target.linked;
  if (unlinked.length && (!replacement || unlinked.length !== 1 || !isUnqueriedReplacement(target, root, family, now))) {
    return { ...result, eligibilityMessage: "La solicitud abierta no coincide con el trámite original o ya registra otro intento de consulta." };
  }
  if (replacement && linked.some(d => d.closedReason === "DUPLICADA" && !duplicatePointsToTarget(d, target))) {
    return { ...result, eligibilityMessage: "La solicitud anterior figura duplicada, pero no se pudo verificar su referencia a la solicitud abierta." };
  }
  if (replacement && state.replacementBlocked) {
    return { ...result, eligibilityMessage: "Hay un trámite cerrado que todavía impide retomar la solicitud abierta según los controles de la fábrica." };
  }
  const safeDrafts = linked.length > 0 && linked.every(d => {
    const assessment = family.find(a => a.id === d.linkedAssessmentId);
    if (!assessment || !sameAssessmentOwner(d, assessment)) return false;
    if (replacement) return d.estado === "CERRADO" && isNewerDraft(target, d) && sameAssessmentOwner(target, assessment) &&
      (RELEASED_CLOSED_REASONS.has(d.closedReason || "") || (d.closedReason === "DUPLICADA" && duplicatePointsToTarget(d, target)));
    return (d.estado === "ABIERTO" && d.expiresAt > now) || (d.estado === "CERRADO" && CLOSED_REASONS.has(d.closedReason || ""));
  });
  if (!safeDrafts) {
    return { ...result, eligibilityMessage: "La solicitud histórica no coincide con el trámite abierto o su cierre no permite una liberación segura." };
  }
  if (replacement && !replacementPercentageEligible(target)) {
    return { ...result, eligibilityMessage: "La solicitud abierta tiene un intento o autorización porcentual incompatible con una nueva consulta." };
  }
  if (target && !replacement && (target.percentageAuthorizationSourceId !== null || (!target.percentageControlled && target.percentageDecision !== null) || (target.percentageControlled &&
    (!target.percentageAttemptFinal || !["QUERY", "BYPASS"].includes(target.percentageDecision || "") ||
      target.percentageAssessmentId !== target.linkedAssessmentId)))) {
    return { ...result, eligibilityMessage: "La solicitud abierta tiene una autorización porcentual individual o reutilizada. Debe resolverse su trámite antes de usar una nueva solicitud.", requiresNewSolicitud: true };
  }
  return { ...result, eligible: true, eligibilityMessage: "Administración Central puede autorizar una consulta anticipada con nuevo consentimiento y posible nuevo cobro.", requiresNewSolicitud: !target };
}

export async function lookupEarlyRequery(input: LookupInput): Promise<EarlyRequeryCandidate | null> {
  const identity = scope(input);
  await requireSchema();
  await requireCentral(prisma, identity.actorUserId);
  const current = await loadAssessmentState(prisma, identity);
  return current ? candidate(current) : null;
}

export async function authorizeEarlyRequery(input: AuthorizeInput): Promise<EarlyRequeryCandidate> {
  const identity = scope(input);
  const assessmentId = typeof input.assessmentId === "string" ? input.assessmentId.toLowerCase() : "";
  const mutationId = typeof input.mutationId === "string" ? input.mutationId.toLowerCase() : "";
  const reason = typeof input.reason === "string" ? input.reason.normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";
  if (!UUID.test(assessmentId)) fail("INVALID_ASSESSMENT_ID", 400, "La evaluación seleccionada no es válida.");
  if (!UUID.test(mutationId)) fail("INVALID_MUTATION_ID", 400, "El identificador de operación no es válido.");
  if (reason.length < 10 || reason.length > 300) fail("INVALID_REASON", 400, "Escribe un motivo de 10 a 300 caracteres.");
  if (input.riskAcknowledged !== true) fail("RISK_ACK_REQUIRED", 400, "Confirma el nuevo consentimiento requerido y el posible cobro.");
  await requireSchema();
  await requireCentral(prisma, identity.actorUserId);
  const preliminary = await loadAssessmentState(prisma, identity);
  if (!preliminary) fail("ASSESSMENT_NOT_FOUND", 404, "No se encontró una consulta vinculada a la cédula.");
  return prisma.$transaction(async db => {
    // Existing seller operations take the solicitud lock before the document lock.
    for (const draft of preliminary.drafts) await lockSolicitudOperationMutation(db, draft.id);
    await lockSolicitudIdentityMutation(db, "document", identity.documentNumber);
    await db.$executeRawUnsafe("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0::bigint))",
      `datacredito-document:${identity.providerEnvironment}:${identity.documentHash}`);
    await requireCentral(db, identity.actorUserId, true);
    const current = await loadAssessmentState(db, identity, true);
    if (!current) fail("STATE_CHANGED", 409, "La consulta cambió. Vuelve a buscar la cédula.");
    const replay = current.authorization;
    if (replay?.mutationId === mutationId && replay.assessmentId === assessmentId &&
        replay.actorUserId === identity.actorUserId && replay.reason === reason) return candidate(current);
    const duplicateMutation = await db.$queryRawUnsafe<Array<{ exists: boolean }>>(`
      SELECT EXISTS(SELECT 1 FROM "DataCreditoEarlyRequeryAuthorization" WHERE "mutationId"=$1::uuid) AS "exists"`, mutationId);
    if (duplicateMutation[0]?.exists) fail("STATE_CHANGED", 409, "Ese identificador de operación ya fue utilizado. Vuelve a buscar la cédula.");
    if (current.root.id !== assessmentId || current.root.id !== preliminary.root.id || current.drafts.length !== preliminary.drafts.length ||
        current.drafts.some(draft => !preliminary.drafts.some(original => original.id === draft.id))) {
      fail("STATE_CHANGED", 409, "La consulta o la solicitud cambió. Vuelve a buscar la cédula.");
    }
    const [authorizationTime] = await db.$queryRawUnsafe<Array<{ now: Date }>>(`SELECT date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC') AS now`);
    current.now = authorizationTime.now;
    const selected = candidate(current);
    if (!selected.eligible) fail("NOT_ELIGIBLE", 409, selected.eligibilityMessage);
    const preview = candidate(preliminary);
    if (!preview.eligible || preview.draftId !== selected.draftId || preview.requiresNewSolicitud !== selected.requiresNewSolicitud) {
      fail("STATE_CHANGED", 409, "La solicitud que recibiría la liberación cambió. Vuelve a buscar la cédula.");
    }
    const targetId = selected.requiresNewSolicitud ? null : selected.draftId;
    const ids = JSON.stringify(current.family.map(a => a.id));
    const retention = new Date(Math.max(current.now.getTime() + 15 * 24 * 60 * 60 * 1000,
      ...current.family.map(a => a.retainedUntil.getTime())));
    await db.$executeRawUnsafe(`INSERT INTO "DataCreditoEarlyRequeryAuthorization" (
        "assessmentId","mutationId","documentHash","providerEnvironment","actorUserId","reason","riskAcknowledged",
        "authorizedAt","originalExpiresAt","expiresAt","retainedUntil","familyAssessmentIds","targetSolicitudId"
      ) VALUES ($1::uuid,$2::uuid,$3,$4,$5,$6,true,$7::timestamp,$8::timestamp,$8::timestamp,$9::timestamp,
        ARRAY(SELECT value::uuid FROM jsonb_array_elements_text($10::jsonb)), $11::integer)`,
      assessmentId, mutationId, identity.documentHash, identity.providerEnvironment, identity.actorUserId, reason,
      current.now, current.root.expiresAt, retention, ids, targetId);
    const changed = await db.$executeRawUnsafe(`UPDATE "DataCreditoAssessment"
      SET "expiresAt"=LEAST("expiresAt",$1::timestamp)
      WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text($2::jsonb))`, current.now, ids);
    if (changed !== current.family.length) fail("STATE_CHANGED", 409, "No fue posible retirar toda la vigencia original.");
    if (targetId !== null) {
      const updated = await db.$executeRawUnsafe(`UPDATE "CreditoBorrador" SET
        "dataCreditoAssessmentId"=NULL,"dataCreditoStatus"='PENDING',"dataCreditoErrorCode"='ASSESSMENT_RETRY_AUTHORIZED',
        payload=(COALESCE(payload,'{}'::jsonb)-ARRAY['dataCreditoAssessmentId','dataCreditoOffer','dataCreditoApproval',
          'creditRiskExceptionId','creditAuthorizationSource','creditAuthorizationKind','cuotaInicial','plazoMeses'])||jsonb_build_object(
          'dataCreditoStatus','PENDING','dataCreditoErrorCode','ASSESSMENT_RETRY_AUTHORIZED','dataCreditoUpdatedAt',$2::timestamp),
        "updatedAt"=$2::timestamp WHERE id=$1 AND estado='ABIERTO' AND "currentStep"=1 AND "creditoId" IS NULL`,
        targetId, current.now);
      if (updated !== 1) fail("STATE_CHANGED", 409, "La solicitud cambió y no pudo prepararse para una consulta nueva.");
    }
    return { ...selected, eligible: false, eligibilityMessage: "Liberación anticipada autorizada. La nueva consulta requiere consentimiento del titular y consume el cupo habitual.",
      draftId: targetId ?? selected.draftId,
      authorization: { status: "AVAILABLE", authorizedAt: current.now.toISOString(), expiresAt: current.root.expiresAt.toISOString(), targetSolicitudId: targetId } };
  }, { maxWait: 5_000, timeout: 60_000 });
}
