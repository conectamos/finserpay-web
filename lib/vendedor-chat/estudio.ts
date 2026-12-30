import "server-only";
import prisma from "@/lib/prisma";
import { assertDocumentNotBlacklisted } from "@/lib/document-blacklist";
import { getDataCreditoPublicConfig } from "@/lib/datacredito/config";
import { resolveDataCreditoManualCreditLimit } from "@/lib/datacredito/manual-credit-limits";
import {
  DATACREDITO_MAX_FINANCED_AMOUNT_LIMIT, normalizeDataCreditoPlatform,
  parseDataCreditoPolicyFinancialSettings, resolveDataCreditoOfferFinancingTerms,
} from "@/lib/datacredito/policy";
import { getActiveCreditRiskExceptionForDraft, getCreditRiskAuthorizationForDraft } from "@/lib/datacredito/risk-exception";
import {
  buildDataCreditoIdentityHashes, dataCreditoAssessmentMatchesScope,
  getDataCreditoAssessmentDocumentState, getDataCreditoAssessmentResumeIdentity, normalizeDataCreditoSurname,
} from "@/lib/datacredito/storage";
import { validDocument } from "./dialogue";
import { canUseSellerChat } from "./permission";
import type { SellerChatActor, SellerChatReply } from "./types";

type StudyDraft = {
  id: number;
  revision: string;
  usuarioId: number;
  vendedorId: number;
  aliadoId: number;
  sedeId: number;
  assessmentId: string | null;
  platform: string | null;
  firstSurname: string | null;
  riskId: string | null;
  manualId: string | null;
  validUntil: Date;
  consistent: boolean;
};

const blocked = (text: string): SellerChatReply => ({ status: "blocked", text });
const unavailable = () => blocked("No encontré una solicitud abierta para esta cédula. Comprueba el número en Solicitudes. Si ya se convirtió en venta, sus condiciones dejan de estar disponibles.");
const review = () => blocked("Encontré la solicitud, pero no pude verificar una oferta vigente. Revisa el estudio en Solicitudes antes de cotizar.");
const expired = () => blocked("Tu solicitud venció. Abre Solicitudes y revisa el historial antes de iniciar otra gestión.");
const rejected = () => blocked("La solicitud se encuentra rechazada y no se puede continuar.");

// Use the same materialization and signature boundaries as findActiveByIdentity.
// An autosave without a study or signature must not hide the actual application.
// Resolve a unique open application across all allies. The originating scope
// still determines which study can authorize a quote for that application.
const activeDraft = `
  WITH requests AS MATERIALIZED (
    SELECT d.id, d."sedeId", d."vendedorId", d."withdrawalRequestedAt", d."closedReason",
      (d.estado='ABIERTO' AND (d."identitySigningReachedAt" IS NOT NULL OR d."withdrawalRequestedAt" IS NOT NULL
        OR COALESCE(d."expiresAt", d."createdAt" + INTERVAL '15 days') > clock_timestamp())) AS active,
      (NULLIF(d."payload"->>'clienteDocumento','') IS NULL OR
        regexp_replace(d."payload"->>'clienteDocumento','[^0-9]','','g') = $1::text) AS consistent
    FROM "CreditoBorrador" d
    WHERE regexp_replace(COALESCE(d."clienteDocumento",''), '[^0-9]', '', 'g') = $1::text
      AND d."creditoId" IS NULL AND (d.estado='ABIERTO' OR (d.estado='CERRADO' AND d."closedReason" IN ('EXPIRADA','EXPIRADA_15_DIAS')))
      AND (d."identitySigningReachedAt" IS NOT NULL OR d."dataCreditoAssessmentId" IS NOT NULL
        OR UPPER(d."payload"->>'solicitudOrigen') = 'DATACREDITO'
        OR NULLIF(d."payload"->>'dataCreditoStatus','') IS NOT NULL
        OR NULLIF(d."payload"->>'dataCreditoAssessmentId','') IS NOT NULL)
  ), matches AS (
    SELECT * FROM requests WHERE active
    LIMIT 2
  )`;
const activeOwner = `
  FROM matches m
  JOIN "CreditoBorrador" d ON d."id" = m."id"
  JOIN "Sede" s ON s."id" = d."sedeId" AND s."activa"
  JOIN "Aliado" a ON a."id" = s."aliadoId" AND a."activo"
  JOIN "Vendedor" v ON v."id" = d."vendedorId" AND v."activo"
  WHERE (SELECT count(*) FROM matches) = 1
    AND m."withdrawalRequestedAt" IS NULL AND m."closedReason" IS NULL AND d."closedAt" IS NULL AND m.consistent`;

// A rejected application may have been closed before a risk assessment
// existed. Read its final state directly. A later materialized request, or a
// current open request, takes precedence over an older rejection.
async function latestRejection(documento: string) {
  const [row] = await prisma.$queryRawUnsafe<Array<{ rejected: boolean }>>(
    `${activeDraft}, last_request AS (
      SELECT d.estado, d."closedReason", d."creditoId",
        (NULLIF(d."payload"->>'clienteDocumento','') IS NULL OR
          regexp_replace(d."payload"->>'clienteDocumento','[^0-9]','','g') = $1::text)
          AND (d."dataCreditoAssessmentId" IS NULL OR NULLIF(d."payload"->>'dataCreditoAssessmentId','') IS NULL
            OR d."dataCreditoAssessmentId"::text=d."payload"->>'dataCreditoAssessmentId') AS consistent,
        COALESCE(d."dataCreditoAssessmentId", CASE
          WHEN d."payload"->>'dataCreditoAssessmentId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          THEN (d."payload"->>'dataCreditoAssessmentId')::uuid END) AS assessment_id
      FROM "CreditoBorrador" d
      WHERE regexp_replace(COALESCE(d."clienteDocumento",''), '[^0-9]', '', 'g') = $1::text
        AND (d."creditoId" IS NOT NULL OR d."closedReason" IS NOT NULL
          OR d."identitySigningReachedAt" IS NOT NULL OR d."dataCreditoAssessmentId" IS NOT NULL
          OR UPPER(d."payload"->>'solicitudOrigen') = 'DATACREDITO'
          OR NULLIF(d."payload"->>'dataCreditoStatus','') IS NOT NULL
          OR NULLIF(d."payload"->>'dataCreditoAssessmentId','') IS NOT NULL)
      ORDER BY d."createdAt" DESC, d.id DESC LIMIT 1
    )
    SELECT EXISTS (
      SELECT 1 FROM last_request r
      WHERE r.estado='CERRADO' AND r."closedReason"='RECHAZADA'
        AND r."creditoId" IS NULL AND r.consistent
        AND NOT EXISTS (SELECT 1 FROM "DataCreditoAssessment" a
          WHERE a.id = r.assessment_id AND (a."creditId" IS NOT NULL OR a."consumedAt" IS NOT NULL))
    ) AND NOT EXISTS (SELECT 1 FROM matches) AS rejected`,
    documento,
  );
  return row?.rejected === true;
}

function displayName(input: string | null | undefined, documento: string) {
  const value = input?.trim().replace(/\s+/gu, " ");
  const digits = value?.replace(/\D/g, "") ?? "";
  if (!value || value.length > 120 || !/\p{L}/u.test(value) ||
      /@|https?:|www\.|[\p{Cc}\p{Cf}]/iu.test(value) || digits.length >= 5 || digits.includes(documento)) return null;
  return value;
}

// The separate location request never reads an assessment.
async function locate({ seller, user }: SellerChatActor, documento: string, fallback = false): Promise<SellerChatReply> {
  const [row] = await prisma.$queryRawUnsafe<Array<{
    aliado: string | null; sede: string | null; vendedor: string | null;
    conflict: boolean; withdrawal: boolean; expired: boolean;
  }>>(
    `${activeDraft}, owned AS (
      SELECT r.* FROM requests r
      JOIN "Sede" s ON s.id=r."sedeId" AND s.activa
      JOIN "Aliado" a ON a.id=s."aliadoId" AND a.activo
      WHERE r."vendedorId"=$2 AND a.id=$3 AND r.consistent
    ), location AS (
      SELECT a."nombre" AS aliado, s."nombre" AS sede, v."nombre" AS vendedor
      ${activeOwner})
    SELECT loc.*,
      ((SELECT count(*) FROM matches)>1 AND EXISTS(SELECT FROM owned WHERE active)) AS conflict,
      EXISTS(SELECT FROM owned WHERE active AND "withdrawalRequestedAt" IS NOT NULL) AS withdrawal,
      (NOT EXISTS(SELECT FROM matches) AND EXISTS(SELECT FROM owned WHERE NOT active)) AS expired
    FROM (SELECT 1) base LEFT JOIN location loc ON true`,
    documento, seller.id, user.aliadoId,
  );
  if (row?.conflict) return blocked("No puedo identificar una sola solicitud activa. Revisa tus registros en Solicitudes y pide ayuda a soporte para resolver la coincidencia.");
  if (row?.withdrawal) return blocked("Tu solicitud tiene un desistimiento pendiente. Revisa su estado en Solicitudes antes de continuar.");
  if (fallback && await latestRejection(documento)) return rejected();
  if (row?.expired) return expired();
  if (fallback) return unavailable();
  const aliado = displayName(row?.aliado, documento);
  const sede = displayName(row?.sede, documento);
  const vendedor = displayName(row?.vendedor, documento);
  if (!aliado || !sede || !vendedor) return unavailable();
  return { status: "ok", text: "Esta es la ubicación de la solicitud activa.", fields: [
    { label: "Aliado", value: aliado },
    { label: "Sede", value: sede },
    { label: "Vendedor titular", value: vendedor },
  ] };
}

// Read-only projection. Never use this lookup to authorize changes, take
// ownership of the application or change the seller recorded in the journal.
async function activeStudy(documento: string) {
  const [draft] = await prisma.$queryRawUnsafe<StudyDraft[]>(
    `${activeDraft}
      SELECT d."id", d.xmin::text AS revision, d."usuarioId", d."vendedorId", d."sedeId", s."aliadoId",
        COALESCE(d."dataCreditoAssessmentId"::text, NULLIF(d."payload"->>'dataCreditoAssessmentId','')) AS "assessmentId",
        COALESCE(NULLIF(d."plataforma",''), d."payload"->>'plataformaDispositivo') AS platform,
        d."payload"->>'clientePrimerApellido' AS "firstSurname",
        COALESCE(d."expiresAt",d."createdAt"+INTERVAL '15 days') AS "validUntil",
        (d."dataCreditoAssessmentId" IS NULL OR NULLIF(d."payload"->>'dataCreditoAssessmentId','') IS NULL
          OR d."dataCreditoAssessmentId"::text=d."payload"->>'dataCreditoAssessmentId') AS consistent,
        d."creditRiskExceptionId"::text AS "riskId", d."manualSaleAuthorizationId"::text AS "manualId"
      ${activeOwner}`,
    documento,
  );
  return draft;
}

const validAmount = (value: number) => Number.isSafeInteger(value) && value > 0 && value <= DATACREDITO_MAX_FINANCED_AMOUNT_LIMIT;
const validPercent = (value: number) => Number.isFinite(value) && value >= 0 && value <= 100;

// Only inspect the identity hash of the exact retained study owned by this draft.
// The provider's display surname can differ from the original query surname.
async function studyBinding(draft: StudyDraft, documentHash: string, platform: string, environment: string) {
  const [row] = await prisma.$queryRawUnsafe<Array<{ revision: string; surnameHash: string; status: string; busy: boolean }>>(
    `SELECT a.xmin::text AS revision, a."surnameHash", a.status,
      (a."claimTokenHash" IS NOT NULL AND (a."claimExpiresAt" IS NULL OR a."claimExpiresAt">clock_timestamp())) AS busy
    FROM "DataCreditoAssessment" a
    JOIN "CreditoBorrador" d ON d.id=$9 AND d.xmin::text=$10 AND d.estado='ABIERTO'
      AND d."creditoId" IS NULL AND d."closedAt" IS NULL AND d."closedReason" IS NULL
      AND d."withdrawalRequestedAt" IS NULL AND COALESCE(d."expiresAt", d."createdAt"+INTERVAL '15 days')>clock_timestamp()
    WHERE a.id=$1::uuid AND a."documentHash"=$2 AND a.platform=$3 AND a."providerEnvironment"=$4
      AND a."userId"=$5 AND a."sellerId"=$6 AND a."sedeId"=$7 AND a."aliadoId"=$8
      AND a."retainedUntil">clock_timestamp() AND a."consumedAt" IS NULL AND a."creditId" IS NULL`,
    draft.assessmentId, documentHash, platform, environment, draft.usuarioId, draft.vendedorId, draft.sedeId, draft.aliadoId,
    draft.id, draft.revision,
  );
  return row;
}

const colombiaTime = new Intl.DateTimeFormat("es-CO", {
  timeZone: "America/Bogota", day: "2-digit", month: "2-digit", year: "numeric",
  hourCycle: "h23", hour: "2-digit", minute: "2-digit",
});

function validity(date: number) {
  const { day, month, year, hour, minute } = Object.fromEntries(
    colombiaTime.formatToParts(date).map(({ type, value }) => [type, value])
  );
  return `${day}/${month}/${year}, ${hour}:${minute} (hora Colombia)`;
}

async function terms(actor: SellerChatActor, documento: string): Promise<SellerChatReply> {
  const draft = await activeStudy(documento);
  if (!draft) return locate(actor, documento, true);
  if (!(draft.validUntil > new Date())) return blocked("La solicitud sigue en firma, pero la oferta venció. Revisa la firma en Solicitudes antes de cotizar.");
  if (!draft.assessmentId) return blocked("La solicitud todavía no tiene un estudio vinculado. Revisa el avance en Solicitudes.");
  if (!draft.consistent || (draft.riskId && draft.manualId) ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(draft.assessmentId)) return review();
  let firstSurname = normalizeDataCreditoSurname(draft.firstSurname);
  const platform = normalizeDataCreditoPlatform(draft.platform);
  const providerEnvironment = getDataCreditoPublicConfig().environment;
  if (!platform) return review();
  if (providerEnvironment === "not-configured") throw new Error("SELLER_STUDY_UNAVAILABLE");

  // The same live draft may retain its original approval past the inquiry's
  // reuse window. The factory, not the chat, resolves that binding and expiry.
  const scope = { userId: draft.usuarioId, sellerId: draft.vendedorId, sedeId: draft.sedeId, aliadoId: draft.aliadoId };
  const saved = buildDataCreditoIdentityHashes({ documentNumber: documento, firstSurname });
  const binding = await studyBinding(draft, saved.documentHash, platform, providerEnvironment);
  if (!binding) return review();
  if (binding.busy) return blocked("La solicitud se está procesando. Espera a que termine y revisa la oferta en Solicitudes.");
  if (!firstSurname || binding.surnameHash !== saved.surnameHash) {
    // Same encrypted source as the official resume route. Never search by a
    // document alone, substitute another study or disclose the recovered identity.
    const original = await getDataCreditoAssessmentResumeIdentity(draft.assessmentId, documento);
    if (!original || original.documentNumber !== documento) return review();
    firstSurname = normalizeDataCreditoSurname(original.firstSurname);
    if (!firstSurname || buildDataCreditoIdentityHashes({ documentNumber: documento, firstSurname }).surnameHash !== binding.surnameHash) return review();
  }
  const identity = { documentNumber: documento, firstSurname };
  const match = {
    ...scope, ...identity, solicitudId: draft.id, assessmentId: draft.assessmentId, platform, providerEnvironment,
  };
  const authority = await getCreditRiskAuthorizationForDraft(match);
  if (!authority) {
    if (binding.status !== "RECHAZADO") return review();
    const state = await getDataCreditoAssessmentDocumentState({
      id: draft.assessmentId, documentHash: saved.documentHash, providerEnvironment,
    });
    if (state.consumedElsewhere || state.inProgress) return review();
    await assertDocumentNotBlacklisted(documento);
    const current = await activeStudy(documento);
    if (!current || current.id !== draft.id || current.revision !== draft.revision)
      return unavailable();
    if (await getCreditRiskAuthorizationForDraft(match)) return review();
    const checked = await studyBinding(current, saved.documentHash, platform, providerEnvironment);
    return checked?.revision === binding.revision && !checked.busy && checked.status === "RECHAZADO"
      ? rejected() : review();
  }
  const { assessment, offer, source, exceptionId } = authority;
  const hashes = buildDataCreditoIdentityHashes(identity);
  if (assessment.id !== draft.assessmentId || !dataCreditoAssessmentMatchesScope(assessment, scope) ||
      assessment.documentHash !== hashes.documentHash || assessment.surnameHash !== hashes.surnameHash ||
      assessment.platform !== platform || assessment.providerEnvironment !== providerEnvironment ||
      assessment.consumedAt || assessment.creditId != null || !(assessment.retainedUntil > new Date())) return review();
  if (source === "INTERNAL_EXCEPTION") {
    if (!exceptionId || exceptionId !== (authority.authorizationKind === "MANUAL_SALE" ? draft.manualId : draft.riskId)) return review();
  } else if (source !== "DATACREDITO" || draft.manualId || draft.riskId || assessment.status !== "APROBADO") {
    return review();
  }
  try {
    if (offer.policyVersion !== authority.policyVersion || !validPercent(offer.initialPaymentPercentage) ||
        !validPercent(offer.suretyPercentage) || !validAmount(offer.maxFinancedAmount) ||
        !resolveDataCreditoOfferFinancingTerms(platform, offer) ||
        !parseDataCreditoPolicyFinancialSettings(offer.financialSettings)) return review();
  } catch { return review(); }
  // Match credit creation: an internal authorization already fixes its cap.
  const limit = source === "INTERNAL_EXCEPTION" ? offer.maxFinancedAmount :
    (await resolveDataCreditoManualCreditLimit({
      documento, policyMaxFinancedAmount: offer.maxFinancedAmount,
    })).maxFinancedAmount;
  await assertDocumentNotBlacklisted(documento);
  const current = await activeStudy(documento);
  if (!validAmount(limit) || current?.id !== draft.id || current.revision !== draft.revision ||
      current.aliadoId !== draft.aliadoId || current.assessmentId !== draft.assessmentId ||
      current.vendedorId !== draft.vendedorId || current.usuarioId !== draft.usuarioId || current.sedeId !== draft.sedeId ||
      current.manualId !== draft.manualId || current.riskId !== draft.riskId || !current.consistent) return unavailable();
  // A manual authorization may itself have been consumed or revoked without
  // altering the assessment. Resolve it again before projecting any amounts.
  if (source === "INTERNAL_EXCEPTION") {
    const latest = await getActiveCreditRiskExceptionForDraft(match);
    if (!latest || latest.id !== exceptionId || latest.assessmentId !== draft.assessmentId ||
        latest.consumedAt != null || latest.creditId != null || latest.revokedAt != null ||
        (latest.claimTokenHash != null && (!latest.claimExpiresAt || latest.claimExpiresAt > new Date())) ||
        latest.authorizationKind !== authority.authorizationKind ||
        latest.expiresAt.getTime() !== authority.expiresAt.getTime() ||
        latest.offer.initialPaymentPercentage !== offer.initialPaymentPercentage ||
        latest.offer.maxFinancedAmount !== limit) return review();
  }
  const state = await getDataCreditoAssessmentDocumentState(assessment);
  if (state.consumedElsewhere || state.inProgress) return review();
  const checked = await studyBinding(current, hashes.documentHash, platform, providerEnvironment);
  const until = Math.min(current.validUntil.getTime(), authority.expiresAt.getTime(), assessment.retainedUntil.getTime());
  if (checked?.revision !== binding.revision || checked.busy || checked.surnameHash !== hashes.surnameHash ||
      !(until > Date.now())) return review();
  return { status: "ok", text: "Estas son las condiciones vigentes del estudio.", fields: [
    { label: "Inicial", value: offer.initialPaymentPercentage.toLocaleString("es-CO", { maximumFractionDigits: 6 }) + "%" },
    { label: "Cupo máximo", value: "$" + limit.toLocaleString("es-CO") },
    { label: "Vigencia", value: validity(until) },
  ] };
}

export async function consultarEstudio(
  actor: SellerChatActor, documento: string, intent: "condiciones" | "ubicacion",
): Promise<SellerChatReply> {
  if (!canUseSellerChat(actor) || ![actor.user.id, actor.user.aliadoId, actor.seller.id, actor.seller.sedeId]
      .every(id => id != null && Number.isSafeInteger(id) && id > 0) ||
      typeof documento !== "string" || !validDocument(documento) ||
      (intent !== "condiciones" && intent !== "ubicacion")) return unavailable();
  try {
    await assertDocumentNotBlacklisted(documento);
    return await (intent === "ubicacion" ? locate(actor, documento) : terms(actor, documento));
  } catch (error) {
    if (error && typeof error === "object" && "code" in error &&
        (error.code === "DOCUMENT_BLACKLISTED" || error.code === "INVALID_DOCUMENT")) return unavailable();
    // The service records an operational error separately from a missed match.
    throw new Error("SELLER_STUDY_UNAVAILABLE");
  }
}
