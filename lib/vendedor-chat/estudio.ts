import "server-only";
import prisma from "@/lib/prisma";
import { assertDocumentNotBlacklisted } from "@/lib/document-blacklist";
import { canSellerOperateSolicitud } from "@/lib/solicitud-operation-access";
import { getDataCreditoPublicConfig } from "@/lib/datacredito/config";
import { resolveDataCreditoManualCreditLimit } from "@/lib/datacredito/manual-credit-limits";
import {
  DATACREDITO_MAX_FINANCED_AMOUNT_LIMIT, normalizeDataCreditoPlatform,
  parseDataCreditoPolicyFinancialSettings, resolveDataCreditoOfferFinancingTerms,
} from "@/lib/datacredito/policy";
import { getCreditRiskAuthorizationForDraft } from "@/lib/datacredito/risk-exception";
import {
  buildDataCreditoIdentityHashes, dataCreditoAssessmentMatchesScope,
  getDataCreditoAssessmentDocumentState, normalizeDataCreditoSurname,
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
};

function unavailable(): SellerChatReply {
  return { status: "blocked", text: "No pude confirmar una solicitud vigente para esta consulta. Revisa la cédula." };
}

// Count before projecting a seller's scope. Never choose the first of two open
// drafts for one document, even if only one belongs to the current seller.
const activeDraft = `
  WITH matches AS (
    SELECT "id" FROM "CreditoBorrador"
    WHERE regexp_replace("clienteDocumento", '[^0-9]', '', 'g') = $1::text
      AND "estado" = 'ABIERTO' AND "creditoId" IS NULL
      AND COALESCE("expiresAt", "createdAt" + INTERVAL '15 days') > clock_timestamp()
    LIMIT 2
  )`;
const activeOwner = `
  FROM matches m
  JOIN "CreditoBorrador" d ON d."id" = m."id"
  JOIN "Sede" s ON s."id" = d."sedeId" AND s."activa"
  JOIN "Aliado" a ON a."id" = s."aliadoId" AND a."activo"
  JOIN "Vendedor" v ON v."id" = d."vendedorId" AND v."activo"
  WHERE (SELECT count(*) FROM matches) = 1
    AND d."withdrawalRequestedAt" IS NULL AND d."closedReason" IS NULL
    AND (NULLIF(d."payload"->>'clienteDocumento','') IS NULL OR
      regexp_replace(d."payload"->>'clienteDocumento','[^0-9]','','g') = $1::text)`;

function displayName(input: string | null, documento: string) {
  const value = input?.trim().replace(/\s+/gu, " ");
  const digits = value?.replace(/\D/g, "") ?? "";
  if (!value || value.length > 120 || !/\p{L}/u.test(value) ||
      /@|https?:|www\.|[\p{Cc}\p{Cf}]/iu.test(value) || digits.length >= 5 || digits.includes(documento)) return null;
  return value;
}

// This is the only cross-seller projection. It locates the active request
// blocking a new sale without loading its customer, contact or study details.
async function locate(documento: string): Promise<SellerChatReply> {
  const [row] = await prisma.$queryRawUnsafe<Array<{ aliado: string; sede: string; vendedor: string }>>(
    `${activeDraft}
      SELECT a."nombre" AS aliado, s."nombre" AS sede, v."nombre" AS vendedor
      ${activeOwner}
      AND (d."identitySigningReachedAt" IS NOT NULL OR d."dataCreditoAssessmentId" IS NOT NULL
        OR UPPER(d."payload"->>'solicitudOrigen') = 'DATACREDITO'
        OR NULLIF(d."payload"->>'dataCreditoStatus','') IS NOT NULL
        OR NULLIF(d."payload"->>'dataCreditoAssessmentId','') IS NOT NULL)`,
    documento,
  );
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

async function ownStudy({ user, seller }: SellerChatActor, documento: string) {
  const [draft] = await prisma.$queryRawUnsafe<StudyDraft[]>(
    `${activeDraft}
      SELECT d."id", d.xmin::text AS revision, d."usuarioId", d."vendedorId", d."sedeId", s."aliadoId",
        COALESCE(d."dataCreditoAssessmentId"::text, NULLIF(d."payload"->>'dataCreditoAssessmentId','')) AS "assessmentId",
        COALESCE(NULLIF(d."plataforma",''), d."payload"->>'plataformaDispositivo') AS platform,
        d."payload"->>'clientePrimerApellido' AS "firstSurname",
        d."creditRiskExceptionId"::text AS "riskId", d."manualSaleAuthorizationId"::text AS "manualId"
      ${activeOwner}
      AND d."vendedorId" = $2 AND s."aliadoId" = $3`,
    documento, seller.id, user.aliadoId,
  );
  return draft && canSellerOperateSolicitud(seller, user.aliadoId, draft) ? draft : null;
}

const validAmount = (value: number) => Number.isSafeInteger(value) && value > 0 && value <= DATACREDITO_MAX_FINANCED_AMOUNT_LIMIT;
const validPercent = (value: number) => Number.isFinite(value) && value >= 0 && value <= 100;

async function terms(actor: SellerChatActor, documento: string): Promise<SellerChatReply> {
  const draft = await ownStudy(actor, documento);
  if (!draft?.assessmentId || (draft.riskId && draft.manualId)) return unavailable();
  const firstSurname = normalizeDataCreditoSurname(draft.firstSurname);
  const platform = normalizeDataCreditoPlatform(draft.platform);
  const providerEnvironment = getDataCreditoPublicConfig().environment;
  if (!firstSurname || !platform || providerEnvironment === "not-configured") return unavailable();

  // The same live draft may retain its original approval past the inquiry's
  // reuse window. The factory, not the chat, resolves that binding and expiry.
  const scope = { userId: draft.usuarioId, sellerId: draft.vendedorId, sedeId: draft.sedeId, aliadoId: draft.aliadoId };
  const identity = { documentNumber: documento, firstSurname };
  const authority = await getCreditRiskAuthorizationForDraft({
    ...scope, ...identity, solicitudId: draft.id, assessmentId: draft.assessmentId, platform, providerEnvironment,
  });
  if (!authority) return unavailable();
  const { assessment, offer, source, exceptionId } = authority;
  const hashes = buildDataCreditoIdentityHashes(identity);
  if (assessment.id !== draft.assessmentId || !dataCreditoAssessmentMatchesScope(assessment, scope) ||
      assessment.documentHash !== hashes.documentHash || assessment.surnameHash !== hashes.surnameHash ||
      assessment.platform !== platform || assessment.providerEnvironment !== providerEnvironment ||
      assessment.consumedAt || assessment.creditId != null || !(assessment.retainedUntil > new Date())) return unavailable();
  if (source === "INTERNAL_EXCEPTION") {
    if (!exceptionId || exceptionId !== (authority.authorizationKind === "MANUAL_SALE" ? draft.manualId : draft.riskId)) return unavailable();
  } else if (source !== "DATACREDITO" || draft.manualId || draft.riskId || assessment.status !== "APROBADO") {
    return unavailable();
  }
  if (offer.policyVersion !== authority.policyVersion || !validPercent(offer.initialPaymentPercentage) ||
      !validPercent(offer.suretyPercentage) || !validAmount(offer.maxFinancedAmount) ||
      !resolveDataCreditoOfferFinancingTerms(platform, offer) ||
      !parseDataCreditoPolicyFinancialSettings(offer.financialSettings)) return unavailable();
  const state = await getDataCreditoAssessmentDocumentState(assessment);
  if (state.consumedElsewhere || state.inProgress) return unavailable();

  // Match credit creation: an internal authorization already fixes its cap.
  const limit = source === "INTERNAL_EXCEPTION" ? offer.maxFinancedAmount :
    (await resolveDataCreditoManualCreditLimit({
      documento, policyMaxFinancedAmount: offer.maxFinancedAmount,
    })).maxFinancedAmount;
  const current = await ownStudy(actor, documento);
  if (!validAmount(limit) || current?.id !== draft.id || current.revision !== draft.revision ||
      current.aliadoId !== draft.aliadoId || !(authority.expiresAt > new Date())) return unavailable();
  return { status: "ok", text: "Estas son las condiciones vigentes del estudio.", fields: [
    { label: "Inicial", value: offer.initialPaymentPercentage.toLocaleString("es-CO", { maximumFractionDigits: 6 }) + "%" },
    { label: "Cupo máximo", value: "$" + limit.toLocaleString("es-CO") },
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
    return await (intent === "ubicacion" ? locate(documento) : terms(actor, documento));
  } catch {
    return unavailable();
  }
}
