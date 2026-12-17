import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { assertDocumentNotBlacklisted } from "@/lib/document-blacklist";
import { hasCurrentCreditOriginationTerms } from "@/lib/credit-current-origination-terms";
import { getDataCreditoPublicConfig } from "./config";
import { parseDataCreditoPolicyFinancialSettings, resolveDataCreditoOfferFinancingTerms, type DataCreditoOffer, type DataCreditoPolicy } from "./policy";
import { buildDataCreditoIdentityHashes, ensureDataCreditoSchema, getAssignedDataCreditoPolicy, hmacDataCreditoValue, readDataCreditoIdentitySource, type DataCreditoAssessmentMatchInput, type DataCreditoAssessmentRow } from "./storage";
import type { CreditRiskExceptionRow } from "./risk-exception";
import { activeManualSaleAuthorizationSql } from "./manual-sale-authorization-display-sql";

export { activeManualSaleAuthorizationSql } from "./manual-sale-authorization-display-sql";
type Database = Pick<Prisma.TransactionClient, "$queryRawUnsafe" | "$executeRawUnsafe">;
type Match = DataCreditoAssessmentMatchInput & { solicitudId: number };
export type ManualSaleAuthorizationRow = CreditRiskExceptionRow & {
  authorizationKind: "MANUAL_SALE"; rootAssessmentId: string;
  maxFinancedAmount: number; initialPaymentPercentage: number;
  sourcePolicyVersion: number; sourcePolicyRevisionId: string;
  sourceStatus: "APROBADO" | "RECHAZADO" | "NO_EVALUADO";
  sourceDecisionRule: string | null; termsSource: "ASSESSMENT_OFFER" | "ASSIGNED_NO_INFORMATION_BAND";
  sourceOffer: DataCreditoOffer | null; baselineOffer: DataCreditoOffer;
};
type SourceRow = DataCreditoAssessmentRow & {
  solicitudId: number; draftState: string; closedReason: string | null; draftExpiresAt: Date;
  rootAssessmentId: string; rootExpiresAt: Date; rootRetainedUntil: Date;
  authorizationCreatedAt: Date;
  authorizationId: string | null; hasSigning: boolean; hasVeriff: boolean;
};
export type ManualSaleAuthorizationPreview = {
  solicitudId: number; assessmentId: string; documentLast4: string; platform: "ANDROID" | "IPHONE";
  decisionRule: string | null; providerAssessmentStatus: SourceRow["status"];
  expiresAt: string; offer: DataCreditoOffer; alreadyAuthorized: boolean; authorizationId: string | null;
};
export class ManualSaleAuthorizationError extends Error {
  constructor(readonly code: string) { super(code); this.name = "ManualSaleAuthorizationError"; }
}
function fail(code: string): never { throw new ManualSaleAuthorizationError(code); }
const uuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const date = (value: Date | string) => value instanceof Date ? value : new Date(value);
function documentValue(value: unknown): string {
  if (typeof value !== "string" || !/^\d{3,13}$/.test(value)) fail("MANUAL_SALE_DOCUMENT_INVALID");
  return value;
}
function validId(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647; }
function normalize(row: ManualSaleAuthorizationRow): ManualSaleAuthorizationRow {
  return { ...row, authorizationKind: "MANUAL_SALE", expiresAt: date(row.expiresAt), createdAt: date(row.createdAt), updatedAt: date(row.updatedAt),
    revokedAt: row.revokedAt ? date(row.revokedAt) : null, claimedAt: row.claimedAt ? date(row.claimedAt) : null,
    claimExpiresAt: row.claimExpiresAt ? date(row.claimExpiresAt) : null, consumedAt: row.consumedAt ? date(row.consumedAt) : null };
}
async function requireCentral(db: Database, actor: number, lockRows = false) {
  if (!validId(actor)) fail("MANUAL_SALE_CENTRAL_ADMIN_REQUIRED");
  const rows = await db.$queryRawUnsafe<Array<{id: number}>>(`SELECT u."id" FROM "Usuario" u JOIN "Rol" r ON r."id"=u."rolId"
    JOIN "Sede" s ON s."id"=u."sedeId" JOIN "Aliado" a ON a."id"=s."aliadoId"
    WHERE u."id"=$1 AND u."activo"=TRUE AND s."activa"=TRUE AND a."activo"=TRUE
      AND UPPER(r."nombre")='ADMIN' AND UPPER(a."codigo")='FINSERPAY' ${lockRows ? "FOR SHARE OF u,s,a" : ""}`, actor);
  if (!rows[0]) fail("MANUAL_SALE_CENTRAL_ADMIN_REQUIRED");
}
async function lockScope(db: Database, documentHash: string, environment: string, solicitudId: number) {
  await db.$executeRawUnsafe("SELECT pg_advisory_xact_lock(177,$1::integer)", solicitudId);
  await db.$executeRawUnsafe("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0::bigint))", `datacredito-document:${environment}:${documentHash}`);
}
// A source must already be a real, completed, consented provider inquiry bound
// to this request. This operation neither sends a query nor changes its result.
async function sources(db: Database, document: string, solicitudId: number | null = null, lockRows = false): Promise<SourceRow[]> {
  return db.$queryRawUnsafe<SourceRow[]>(`SELECT a.*,CURRENT_TIMESTAMP AS "authorizationCreatedAt",d."id" AS "solicitudId",d."estado" AS "draftState",d."closedReason",
    COALESCE(d."expiresAt",d."createdAt"+INTERVAL '15 days') AS "draftExpiresAt",
    root."id" AS "rootAssessmentId",root."expiresAt" AS "rootExpiresAt",root."retainedUntil" AS "rootRetainedUntil",
    d."manualSaleAuthorizationId"::text AS "authorizationId",
    EXISTS(SELECT 1 FROM "FirmaSeguroProcess" f WHERE f."draftId"=d."id") AS "hasSigning",
    EXISTS(SELECT 1 FROM "VeriffIdentityValidation" v WHERE v."draftId"=d."id") AS "hasVeriff"
    FROM "CreditoBorrador" d JOIN "Sede" s ON s."id"=d."sedeId"
    JOIN "DataCreditoAssessment" a ON a."id"=d."dataCreditoAssessmentId"
    JOIN "DataCreditoAssessment" root ON root."id"=COALESCE(a."reusedFromAssessmentId",a."id")
    WHERE ($1::integer IS NULL OR d."id"=$1) AND REGEXP_REPLACE(COALESCE(d."clienteDocumento",''),'[^0-9]','','g')=$2
      AND a."documentHash"=$3 AND a."providerEnvironment"=$4
      AND d."creditoId" IS NULL AND d."creditRiskExceptionId" IS NULL
      AND (d."manualSaleAuthorizationId" IS NOT NULL OR (d."currentStep"=1
        AND NULLIF(d."imei",'') IS NULL AND NULLIF(d."payload"->>'imei','') IS NULL AND NULLIF(d."payload"->>'deviceUid','') IS NULL))
      AND ((d."estado"='ABIERTO' AND d."closedReason" IS NULL)
        OR (d."estado"='CERRADO' AND d."closedReason"='RECHAZADA' AND d."manualSaleAuthorizationId" IS NULL))
      AND d."usuarioId"=a."userId" AND d."vendedorId" IS NOT DISTINCT FROM a."sellerId" AND d."sedeId"=a."sedeId" AND s."aliadoId" IS NOT DISTINCT FROM a."aliadoId"
      AND UPPER(COALESCE(NULLIF(d."plataforma",''),d."payload"->>'plataformaDispositivo'))=a."platform" AND a."platform" IN ('ANDROID','IPHONE')
      AND (NULLIF(d."payload"->>'dataCreditoAssessmentId','') IS NULL OR d."payload"->>'dataCreditoAssessmentId'=a."id"::text)
      AND (NULLIF(d."payload"->>'clienteDocumento','') IS NULL OR REGEXP_REPLACE(d."payload"->>'clienteDocumento','[^0-9]','','g')=$2)
      AND RIGHT($2,4)=a."documentLast4"
      AND a."providerStatus"='ACCEPTED' AND ((a."status" IN ('APROBADO','RECHAZADO') AND a."decision"=a."status" AND a."transactionCode"='01' AND a."errorCode" IS NULL AND a."offer" IS NOT NULL)
        OR (a."status"='NO_EVALUADO' AND a."decision" IS NULL AND a."score" IS NULL AND a."offer" IS NULL AND a."transactionCode"='07' AND a."errorCode"='NO_EVALUABLE_INFORMATION'))
      AND a."consumedAt" IS NULL AND a."creditId" IS NULL AND a."claimTokenHash" IS NULL
      AND root."documentHash"=a."documentHash" AND root."surnameHash"=a."surnameHash" AND root."providerEnvironment"=a."providerEnvironment" AND root."platform"=a."platform"
      AND root."status"=a."status" AND root."decision" IS NOT DISTINCT FROM a."decision" AND root."score" IS NOT DISTINCT FROM a."score"
      AND root."offer" IS NOT DISTINCT FROM a."offer" AND root."providerStatus"='ACCEPTED' AND root."transactionCode"=a."transactionCode" AND root."errorCode" IS NOT DISTINCT FROM a."errorCode"
      AND root."reusedFromAssessmentId" IS NULL AND root."consumedAt" IS NULL AND root."creditId" IS NULL AND root."claimTokenHash" IS NULL
      AND a."retainedUntil">clock_timestamp() AND root."retainedUntil">clock_timestamp()
      AND ((a."expiresAt">clock_timestamp() AND root."expiresAt">clock_timestamp())
        OR (a."status"='APROBADO' AND d."estado"='ABIERTO' AND REGEXP_REPLACE(COALESCE(d."payload"->>'clienteDocumento',''),'[^0-9]','','g')=$2))
      AND COALESCE(d."expiresAt",d."createdAt"+INTERVAL '15 days')>clock_timestamp()
    ORDER BY d."id" DESC ${lockRows ? "FOR UPDATE OF d,a,root" : ""}`,
    solicitudId, document, hmacDataCreditoValue("document", document), getDataCreditoPublicConfig().environment);
}
async function verifiedSource(row: SourceRow, document: string) {
  const identity = await readDataCreditoIdentitySource(row);
  if (!identity || identity.documentNumber !== document) fail("MANUAL_SALE_PROVIDER_SOURCE_MISMATCH");
  const hashes = buildDataCreditoIdentityHashes({ documentNumber: document, firstSurname: identity.firstSurname });
  if (hashes.documentHash !== row.documentHash || hashes.surnameHash !== row.surnameHash) fail("MANUAL_SALE_PROVIDER_SOURCE_MISMATCH");
}
function validOffer(offer: DataCreditoOffer | null, platform: "ANDROID" | "IPHONE", version: number): offer is DataCreditoOffer {
  try {
    return !!offer && Number.isSafeInteger(version) && version > 0 && offer.policyVersion === version &&
      Number.isSafeInteger(offer.maxFinancedAmount) && offer.maxFinancedAmount > 0 && offer.maxFinancedAmount <= 100_000_000 &&
      Number.isFinite(offer.initialPaymentPercentage) && offer.initialPaymentPercentage >= 0 && offer.initialPaymentPercentage <= 100 &&
      Number.isFinite(offer.suretyPercentage) && offer.suretyPercentage >= 0 && offer.suretyPercentage <= 100 &&
      !!resolveDataCreditoOfferFinancingTerms(platform, offer) && !!parseDataCreditoPolicyFinancialSettings(offer.financialSettings) &&
      hasCurrentCreditOriginationTerms(offer.financialSettings);
  } catch { return false; }
}
function noInformationOffer(policy: DataCreditoPolicy, platform: "ANDROID" | "IPHONE"): DataCreditoOffer {
  const bands = policy.bands.filter(band => band.platform === platform && band.scoreMin === -1 && band.scoreMax === -1);
  const band = bands[0];
  if (bands.length !== 1 || band.decision !== "APROBADO") fail("MANUAL_SALE_NO_INFORMATION_TERMS_NOT_APPROVED");
  const terms = resolveDataCreditoOfferFinancingTerms(platform, band);
  const financialSettings = parseDataCreditoPolicyFinancialSettings(policy.financialSettings);
  if (!terms || !financialSettings) fail("MANUAL_SALE_INVALID_TERMS");
  const offer = { initialPaymentPercentage: band.initialPaymentPercentage, suretyPercentage: band.suretyPercentage,
    maxFinancedAmount: band.maxFinancedAmount, installmentCount: terms.installmentCount, maxInstallmentAmount: terms.maxInstallmentAmount,
    policyVersion: policy.version, financialSettings };
  if (!validOffer(offer, platform, policy.version)) fail("MANUAL_SALE_INVALID_TERMS");
  return offer;
}
async function termsForSource(row: SourceRow, db: Database, lockRows = false) {
  if (row.offer) {
    if (!validOffer(row.offer, row.platform, row.policyVersion)) fail("MANUAL_SALE_INVALID_TERMS");
    return { offer: { ...row.offer }, policyVersion: row.policyVersion, policyRevisionId: row.policyRevisionId, termsSource: "ASSESSMENT_OFFER" as const };
  }
  const assigned = await getAssignedDataCreditoPolicy(row.aliadoId);
  if (assigned.kind !== "READY") fail("MANUAL_SALE_NO_INFORMATION_TERMS_NOT_APPROVED");
  const policy = assigned.policy;
  if (lockRows) {
    const rows = await db.$queryRawUnsafe<Array<{id: string}>>(`SELECT r."id" FROM "Aliado" a
      JOIN "DataCreditoPolicyProfile" p ON p."id"=a."dataCreditoPolicyId" AND p."active"=TRUE
      JOIN "DataCreditoPolicyRevision" r ON r."profileId"=p."id"
      WHERE a."id"=$1 AND r."id"=$2::uuid AND r."version"=$3
        AND NOT EXISTS(SELECT 1 FROM "DataCreditoPolicyRevision" newer WHERE newer."profileId"=r."profileId" AND newer."version">r."version")
      FOR SHARE OF a,p`, row.aliadoId, policy.revisionId, policy.version);
    if (!rows[0]) fail("MANUAL_SALE_POLICY_CHANGED");
  }
  return { offer: noInformationOffer(policy, row.platform), policyVersion: policy.version, policyRevisionId: policy.revisionId, termsSource: "ASSIGNED_NO_INFORMATION_BAND" as const };
}
function expiry(row: SourceRow) {
  // An approved, same live draft already has its original approval lifetime;
  // rejected/no-information inquiries retain their existing inquiry deadline.
  return new Date(Math.min(date(row.authorizationCreatedAt).getTime() + 15 * 86_400_000, date(row.draftExpiresAt).getTime(), date(row.retainedUntil).getTime(), date(row.rootRetainedUntil).getTime(),
    ...(row.status === "APROBADO" && row.draftState === "ABIERTO" ? [] : [date(row.expiresAt).getTime(), date(row.rootExpiresAt).getTime()])));
}
type CompetitionScope = Pick<ManualSaleAuthorizationRow, "id" | "documentHash" | "providerEnvironment" | "assessmentId" | "rootAssessmentId" | "solicitudId">;
async function hasCompetition(db: Database, row: CompetitionScope) {
  const paid = `(c."estado"='ANULADO' OR c."montoCredito"<=GREATEST(0,COALESCE((SELECT SUM(p."valor") FROM "CreditoAbono" p WHERE p."creditoId"=c."id" AND p."estado"<>'ANULADO'),0)))`;
  const rows = await db.$queryRawUnsafe<Array<{blocked: boolean}>>(`SELECT (
    EXISTS(SELECT 1 FROM "DataCreditoAssessment" a WHERE a."documentHash"=$1 AND a."providerEnvironment"=$2 AND a."id" NOT IN ($4::uuid,$5::uuid)
      AND NOT (a."reusedFromAssessmentId"=$5::uuid AND a."consumedAt" IS NULL AND a."creditId" IS NULL AND a."claimTokenHash" IS NULL
        AND EXISTS(SELECT 1 FROM "DataCreditoAssessment" root WHERE root."id"=$5::uuid AND root."documentHash"=a."documentHash" AND root."surnameHash"=a."surnameHash"
          AND root."platform"=a."platform" AND root."providerEnvironment"=a."providerEnvironment" AND root."status"=a."status"
          AND root."decision" IS NOT DISTINCT FROM a."decision" AND root."score" IS NOT DISTINCT FROM a."score"
          AND root."offer" IS NOT DISTINCT FROM a."offer" AND root."providerStatus"=a."providerStatus" AND root."transactionCode"=a."transactionCode" AND root."errorCode" IS NOT DISTINCT FROM a."errorCode")
        AND EXISTS(SELECT 1 FROM "CreditoBorrador" withdrawn JOIN "Sede" ws ON ws."id"=withdrawn."sedeId" WHERE withdrawn."dataCreditoAssessmentId"=a."id"
          AND withdrawn."estado"='CERRADO' AND withdrawn."closedReason"='DESISTIDA' AND withdrawn."creditoId" IS NULL
          AND withdrawn."usuarioId"=a."userId" AND withdrawn."vendedorId" IS NOT DISTINCT FROM a."sellerId" AND withdrawn."sedeId"=a."sedeId" AND ws."aliadoId" IS NOT DISTINCT FROM a."aliadoId")
        AND NOT EXISTS(SELECT 1 FROM "CreditoBorrador" live WHERE live."dataCreditoAssessmentId"=a."id"
          AND COALESCE(live."expiresAt",live."createdAt"+INTERVAL '15 days')>clock_timestamp()
          AND NOT(live."estado"='CERRADO' AND live."closedReason"='DESISTIDA' AND live."creditoId" IS NULL)))
      AND ((a."status" IN ('PENDING','APROBADO','RECHAZADO') AND a."consumedAt" IS NULL AND a."expiresAt">clock_timestamp())
        OR (a."claimTokenHash" IS NOT NULL AND a."claimExpiresAt">clock_timestamp())
        OR (a."consumedAt" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "Credito" c WHERE c."id"=a."creditId" AND ${paid}))))
    OR EXISTS(SELECT 1 FROM "CreditRiskException" e WHERE e."documentHash"=$1 AND e."providerEnvironment"=$2 AND e."revokedAt" IS NULL
      AND ((e."consumedAt" IS NULL AND e."expiresAt">clock_timestamp()) OR (e."claimTokenHash" IS NOT NULL AND e."claimExpiresAt">clock_timestamp())
        OR (e."consumedAt" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "Credito" c WHERE c."id"=e."creditId" AND ${paid}))))
    OR EXISTS(SELECT 1 FROM "PaidCreditCaseAuthorization" e WHERE e."documentHash"=$1 AND e."providerEnvironment"=$2 AND e."revokedAt" IS NULL
      AND ((e."consumedAt" IS NULL AND e."expiresAt">clock_timestamp()) OR (e."claimTokenHash" IS NOT NULL AND e."claimExpiresAt">clock_timestamp())
        OR (e."consumedAt" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "Credito" c WHERE c."id"=e."creditId" AND ${paid}))))
    OR EXISTS(SELECT 1 FROM "ManualSaleAuthorization" e WHERE e."documentHash"=$1 AND e."providerEnvironment"=$2 AND e."id"<>$3::uuid AND e."revokedAt" IS NULL
      AND ((e."consumedAt" IS NULL AND e."expiresAt">clock_timestamp()) OR (e."claimTokenHash" IS NOT NULL AND e."claimExpiresAt">clock_timestamp())
        OR (e."consumedAt" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "Credito" c WHERE c."id"=e."creditId" AND ${paid}))))
    OR EXISTS(SELECT 1 FROM "CreditoBorrador" d WHERE d."id"<>$6 AND d."creditoId" IS NULL
      AND COALESCE(d."expiresAt",d."createdAt"+INTERVAL '15 days')>clock_timestamp()
      AND (d."estado"='ABIERTO' OR (d."estado"='CERRADO' AND d."closedReason"='RECHAZADA'))
      AND EXISTS(SELECT 1 FROM "DataCreditoAssessment" a WHERE a."id"=d."dataCreditoAssessmentId" AND a."documentHash"=$1 AND a."providerEnvironment"=$2))
    ) AS blocked`, row.documentHash, row.providerEnvironment, row.id, row.assessmentId, row.rootAssessmentId, row.solicitudId);
  return rows[0]?.blocked !== false;
}
async function audit(db: Database, row: ManualSaleAuthorizationRow, action: string, actor: number | null = null, reason: string | null = null, mutationId: string | null = null, requestHash: string | null = null) {
  await db.$executeRawUnsafe('INSERT INTO "ManualSaleAuthorizationAudit" ("authorizationId","action","actorUserId","solicitudId","assessmentId","documentHash","reason","mutationId","requestHash") VALUES($1::uuid,$2,$3,$4,$5::uuid,$6,$7,$8::uuid,$9)', row.id, action, actor, row.solicitudId, row.assessmentId, row.documentHash, reason, mutationId, requestHash);
}
export async function previewManualSaleAuthorization(value: unknown, actorUserId: number): Promise<{candidates: ManualSaleAuthorizationPreview[]}> {
  const document = documentValue(value);
  await ensureDataCreditoSchema(); await requireCentral(prisma, actorUserId); await assertDocumentNotBlacklisted(document);
  const candidates: ManualSaleAuthorizationPreview[] = [];
  for (const row of await sources(prisma, document)) {
    if (!row.authorizationId && (row.hasSigning || row.hasVeriff)) continue;
    await verifiedSource(row, document);
    let active: ManualSaleAuthorizationRow | null = null;
    if (row.authorizationId) {
      active = await getActiveManualSaleAuthorizationForDraft({solicitudId: row.solicitudId, assessmentId: row.id, documentNumber: document,
        platform: row.platform, providerEnvironment: row.providerEnvironment, userId: row.userId, sellerId: row.sellerId, sedeId: row.sedeId, aliadoId: row.aliadoId});
      if (!active) continue;
    }
    if (await hasCompetition(prisma, {id: active?.id || "00000000-0000-4000-8000-000000000000", documentHash: row.documentHash, providerEnvironment: row.providerEnvironment,
      assessmentId: row.id, rootAssessmentId: row.rootAssessmentId, solicitudId: row.solicitudId})) continue;
    const offer = active?.offer || (await termsForSource(row, prisma)).offer;
    const expiresAt = active?.expiresAt || expiry(row);
    if (!Number.isFinite(expiresAt.getTime()) || expiresAt <= new Date()) continue;
    candidates.push({solicitudId: row.solicitudId, assessmentId: row.id, documentLast4: document.slice(-4), platform: row.platform,
      decisionRule: row.offer?.decisionRule || null, providerAssessmentStatus: row.status, expiresAt: expiresAt.toISOString(), offer,
      alreadyAuthorized: !!active, authorizationId: active?.id || null});
  }
  return {candidates};
}
export type CreateManualSaleAuthorizationInput = {
  documentNumber: unknown; solicitudId: unknown; assessmentId: unknown; maxFinancedAmount: unknown; initialPaymentPercentage: unknown;
  reason: unknown; riskAcknowledged: unknown; mutationId: unknown; actorUserId: number;
};
export async function createManualSaleAuthorization(input: CreateManualSaleAuthorizationInput): Promise<{authorization: ManualSaleAuthorizationRow; idempotent: boolean}> {
  const document = documentValue(input.documentNumber);
  if (!validId(input.solicitudId) || !uuid(input.assessmentId) || !uuid(input.mutationId) || input.riskAcknowledged !== true) fail("MANUAL_SALE_INPUT_INVALID");
  const {solicitudId, assessmentId, mutationId} = input;
  if (typeof input.maxFinancedAmount !== "number" || !Number.isSafeInteger(input.maxFinancedAmount) || input.maxFinancedAmount < 1 || input.maxFinancedAmount > 100_000_000) fail("MANUAL_SALE_INVALID_AMOUNT");
  if (typeof input.initialPaymentPercentage !== "number" || !Number.isFinite(input.initialPaymentPercentage) || input.initialPaymentPercentage < 0 || input.initialPaymentPercentage > 100 ||
      Math.abs(input.initialPaymentPercentage * 100 - Math.round(input.initialPaymentPercentage * 100)) > 1e-8) fail("MANUAL_SALE_INVALID_INITIAL");
  const maxFinancedAmount = input.maxFinancedAmount, initialPaymentPercentage = input.initialPaymentPercentage;
  const reason = typeof input.reason === "string" ? input.reason.normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";
  if (reason.length < 10 || reason.length > 500) fail("MANUAL_SALE_REASON_REQUIRED");
  await ensureDataCreditoSchema();
  const documentHash = hmacDataCreditoValue("document", document), environment = getDataCreditoPublicConfig().environment;
  const requestHash = createHash("sha256").update(JSON.stringify([solicitudId, assessmentId, documentHash, maxFinancedAmount, initialPaymentPercentage, input.actorUserId, reason, true])).digest("hex");
  return prisma.$transaction(async tx => {
    await assertDocumentNotBlacklisted(document, tx); await lockScope(tx, documentHash, environment, solicitudId); await requireCentral(tx, input.actorUserId, true);
    const replay = await tx.$queryRawUnsafe<ManualSaleAuthorizationRow[]>('SELECT * FROM "ManualSaleAuthorization" WHERE "mutationId"=$1::uuid FOR UPDATE', mutationId);
    if (replay[0]) {
      if (replay[0].requestHash !== requestHash) fail("MANUAL_SALE_MUTATION_CONFLICT");
      return {authorization: normalize(replay[0]), idempotent: true};
    }
    const row = (await sources(tx, document, solicitudId, true))[0];
    if (!row || row.id !== assessmentId || row.authorizationId || row.hasSigning || row.hasVeriff) fail("MANUAL_SALE_DRAFT_NOT_ELIGIBLE");
    await verifiedSource(row, document);
    const terms = await termsForSource(row, tx, true);
    const offer: DataCreditoOffer = {...terms.offer, maxFinancedAmount, initialPaymentPercentage};
    const id = randomUUID();
    if (await hasCompetition(tx, {id, documentHash, providerEnvironment: environment, assessmentId, rootAssessmentId: row.rootAssessmentId, solicitudId})) fail("MANUAL_SALE_DOCUMENT_IN_USE");
    const expiresAt = expiry(row);
    if (!Number.isFinite(expiresAt.getTime()) || expiresAt <= new Date()) fail("MANUAL_SALE_EXPIRED");
    const inserted = await tx.$queryRawUnsafe<ManualSaleAuthorizationRow[]>(`INSERT INTO "ManualSaleAuthorization"
      ("id","mutationId","requestHash","solicitudId","assessmentId","rootAssessmentId","documentHash","surnameHash","platform","providerEnvironment","userId","sellerId","sedeId","aliadoId",
       "actorUserId","reason","riskAcknowledged","maxFinancedAmount","initialPaymentPercentage","policyVersion","policyRevisionId","sourcePolicyVersion","sourcePolicyRevisionId","sourceStatus","sourceDecisionRule","termsSource",
       "providerStatus","transactionCode","historyCode","errorCode","sourceOffer","baselineOffer","offer","expiresAt")
      VALUES($1::uuid,$2::uuid,$3,$4,$5::uuid,$6::uuid,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,TRUE,$17,$18,$19,$20::uuid,$21,$22::uuid,$23,$24,$25,'ACCEPTED',$26,NULL,$27,$28::jsonb,$29::jsonb,$30::jsonb,$31) RETURNING *`,
      id, mutationId, requestHash, solicitudId, row.id, row.rootAssessmentId, row.documentHash, row.surnameHash, row.platform, row.providerEnvironment, row.userId, row.sellerId, row.sedeId, row.aliadoId,
      input.actorUserId, reason, maxFinancedAmount, initialPaymentPercentage, terms.policyVersion, terms.policyRevisionId, row.policyVersion, row.policyRevisionId, row.status, row.offer?.decisionRule || null, terms.termsSource,
      row.transactionCode, row.errorCode, row.offer ? JSON.stringify(row.offer) : null, JSON.stringify(terms.offer), JSON.stringify(offer), expiresAt);
    const authorization = normalize(inserted[0]);
    const changed = await tx.$queryRawUnsafe<Array<{id: number}>>(`UPDATE "CreditoBorrador" SET "estado"='ABIERTO',"closedReason"=NULL,"closedAt"=NULL,"manualSaleAuthorizationId"=$2::uuid,
      "payload"=COALESCE("payload",'{}'::jsonb)||jsonb_build_object('manualSaleAuthorizationId',$2::text,'creditRiskExceptionId',$2::text,'creditAuthorizationSource','INTERNAL_EXCEPTION','creditAuthorizationKind','MANUAL_SALE','dataCreditoAssessmentId',$3::text),"updatedAt"=clock_timestamp()
      WHERE "id"=$1 AND "creditoId" IS NULL AND "manualSaleAuthorizationId" IS NULL AND "creditRiskExceptionId" IS NULL AND "dataCreditoAssessmentId"=$3::uuid
        AND (("estado"='ABIERTO' AND "closedReason" IS NULL) OR ("estado"='CERRADO' AND "closedReason"='RECHAZADA')) RETURNING "id"`, solicitudId, id, assessmentId);
    if (changed.length !== 1) fail("MANUAL_SALE_DRAFT_NOT_ELIGIBLE");
    await audit(tx, authorization, "AUTHORIZED", input.actorUserId, reason);
    return {authorization, idempotent: false};
  }, {maxWait: 5000, timeout: 30000});
}
export async function getActiveManualSaleAuthorizationForDraft(input: Omit<Match, "firstSurname"> & {firstSurname?: string}, db: Database = prisma): Promise<ManualSaleAuthorizationRow | null> {
  if (!validId(input.solicitudId) || !uuid(input.assessmentId) || !/^\d{3,13}$/.test(input.documentNumber)) return null;
  const surnameHash = input.firstSurname === undefined ? null : buildDataCreditoIdentityHashes({documentNumber: input.documentNumber, firstSurname: input.firstSurname}).surnameHash;
  const rows = await db.$queryRawUnsafe<ManualSaleAuthorizationRow[]>(`SELECT authority.* FROM "CreditoBorrador" d JOIN "Sede" s ON s."id"=d."sedeId"
    JOIN "DataCreditoAssessment" dc ON dc."id"=d."dataCreditoAssessmentId" JOIN "ManualSaleAuthorization" authority ON authority."id"=d."manualSaleAuthorizationId"
    WHERE d."id"=$1 AND dc."id"=$2::uuid AND authority."documentHash"=$3 AND ($4::text IS NULL OR authority."surnameHash"=$4)
      AND REGEXP_REPLACE(COALESCE(d."clienteDocumento",''),'[^0-9]','','g')=$5 AND authority."platform"=$6 AND authority."providerEnvironment"=$7
      AND authority."userId"=$8 AND authority."sellerId" IS NOT DISTINCT FROM $9::integer AND authority."sedeId"=$10 AND authority."aliadoId" IS NOT DISTINCT FROM $11::integer
      AND ${activeManualSaleAuthorizationSql({draft: "d", assessment: "dc", allyId: 's."aliadoId"'})} LIMIT 1`, input.solicitudId, input.assessmentId,
    hmacDataCreditoValue("document", input.documentNumber), surnameHash, input.documentNumber, input.platform, input.providerEnvironment, input.userId, input.sellerId, input.sedeId, input.aliadoId);
  const row = rows[0] ? normalize(rows[0]) : null;
  return row && validOffer(row.offer, row.platform, row.policyVersion) ? row : null;
}
export async function claimManualSaleAuthorization(input: Match & {exceptionId: string; actorUserId?: number}) {
  if (!validId(input.solicitudId) || !uuid(input.exceptionId)) return null;
  return prisma.$transaction(async tx => {
    await assertDocumentNotBlacklisted(input.documentNumber, tx);
    await lockScope(tx, hmacDataCreditoValue("document", input.documentNumber), input.providerEnvironment, input.solicitudId);
    const row = await getActiveManualSaleAuthorizationForDraft(input, tx);
    if (!row || row.id !== input.exceptionId || await hasCompetition(tx, row)) return null;
    const token = randomBytes(32).toString("base64url");
    const rows = await tx.$queryRawUnsafe<ManualSaleAuthorizationRow[]>(`UPDATE "ManualSaleAuthorization" SET "claimedAt"=clock_timestamp(),"claimTokenHash"=$2,
      "claimExpiresAt"=LEAST("expiresAt",clock_timestamp()+INTERVAL '5 minutes'),"updatedAt"=clock_timestamp()
      WHERE "id"=$1::uuid AND "consumedAt" IS NULL AND "revokedAt" IS NULL AND "expiresAt">clock_timestamp()
        AND ("claimTokenHash" IS NULL OR "claimExpiresAt"<=clock_timestamp()) RETURNING *`, row.id, hmacDataCreditoValue("manual-sale-claim", token));
    if (!rows[0]) return null;
    const exception = normalize(rows[0]); await audit(tx, exception, "CLAIMED", input.actorUserId ?? null);
    return {exception, claimToken: token};
  });
}
export async function consumeManualSaleAuthorization(input: Match & {exceptionId: string; claimToken: string; creditId: number; actorUserId?: number}, tx: Prisma.TransactionClient): Promise<boolean> {
  if (!validId(input.solicitudId) || !uuid(input.exceptionId) || !input.claimToken || !validId(input.creditId)) return false;
  await assertDocumentNotBlacklisted(input.documentNumber, tx);
  await lockScope(tx, hmacDataCreditoValue("document", input.documentNumber), input.providerEnvironment, input.solicitudId);
  const row = await getActiveManualSaleAuthorizationForDraft(input, tx);
  if (!row || row.id !== input.exceptionId || await hasCompetition(tx, row)) return false;
  const credits = await tx.$queryRawUnsafe<Array<{id: number}>>(`SELECT c."id" FROM "Credito" c WHERE c."id"=$1
    AND REGEXP_REPLACE(COALESCE(c."clienteDocumento",''),'[^0-9]','','g')=$2 AND c."usuarioId"=$3 AND c."sedeId"=$4 AND c."vendedorId" IS NOT DISTINCT FROM $5::integer
    AND c."estado"<>'ANULADO' AND c."createdAt">=$6 AND c."saldoBaseFinanciado">0 AND c."saldoBaseFinanciado"<=$7
    AND c."valorEquipoTotal">0 AND c."cuotaInicial">=c."valorEquipoTotal"*$8/100.0-0.01 LIMIT 1 FOR SHARE OF c`,
    input.creditId, input.documentNumber, input.userId, input.sedeId, input.sellerId, row.createdAt, row.maxFinancedAmount, row.initialPaymentPercentage);
  if (!credits[0]) return false;
  // The ordinary origination service verifies the complete financial snapshot
  // and minimum initial before inserting this credit in the same transaction.
  const consumed = await tx.$queryRawUnsafe<ManualSaleAuthorizationRow[]>(`UPDATE "ManualSaleAuthorization" SET "consumedAt"=clock_timestamp(),"creditId"=$3,
    "claimTokenHash"=NULL,"claimExpiresAt"=NULL,"updatedAt"=clock_timestamp()
    WHERE "id"=$1::uuid AND "claimTokenHash"=$2 AND "claimExpiresAt">clock_timestamp() AND "consumedAt" IS NULL AND "revokedAt" IS NULL AND "expiresAt">clock_timestamp() RETURNING *`,
    row.id, hmacDataCreditoValue("manual-sale-claim", input.claimToken), input.creditId);
  if (!consumed[0]) return false;
  await audit(tx, normalize(consumed[0]), "CONSUMED", input.actorUserId ?? null); return true;
}
export async function releaseManualSaleAuthorization(input: Match & {exceptionId: string; claimToken: string; actorUserId?: number}) {
  if (!validId(input.solicitudId) || !uuid(input.exceptionId) || !input.claimToken) return;
  await prisma.$transaction(async tx => {
    await assertDocumentNotBlacklisted(input.documentNumber, tx);
    await lockScope(tx, hmacDataCreditoValue("document", input.documentNumber), input.providerEnvironment, input.solicitudId);
    const rows = await tx.$queryRawUnsafe<ManualSaleAuthorizationRow[]>(`UPDATE "ManualSaleAuthorization" SET "claimTokenHash"=NULL,"claimExpiresAt"=NULL,"updatedAt"=clock_timestamp()
      WHERE "id"=$1::uuid AND "claimTokenHash"=$2 AND "solicitudId"=$3 AND "assessmentId"=$4::uuid AND "documentHash"=$5 AND "surnameHash"=$6
        AND "platform"=$7 AND "providerEnvironment"=$8 AND "userId"=$9 AND "sellerId" IS NOT DISTINCT FROM $10::integer AND "sedeId"=$11 AND "aliadoId" IS NOT DISTINCT FROM $12::integer
        AND "consumedAt" IS NULL AND "revokedAt" IS NULL RETURNING *`, input.exceptionId, hmacDataCreditoValue("manual-sale-claim", input.claimToken), input.solicitudId,
      input.assessmentId, hmacDataCreditoValue("document", input.documentNumber), buildDataCreditoIdentityHashes(input).surnameHash,
      input.platform, input.providerEnvironment, input.userId, input.sellerId, input.sedeId, input.aliadoId);
    if (rows[0]) await audit(tx, normalize(rows[0]), "RELEASED", input.actorUserId ?? null);
  });
}
export async function revokeManualSaleAuthorization(input: {authorizationId: unknown; reason: unknown; mutationId: unknown; actorUserId: number}): Promise<{authorization: ManualSaleAuthorizationRow; idempotent: boolean}> {
  if (!uuid(input.authorizationId) || !uuid(input.mutationId)) fail("MANUAL_SALE_INPUT_INVALID");
  const reason = typeof input.reason === "string" ? input.reason.normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";
  if (reason.length < 10 || reason.length > 500) fail("MANUAL_SALE_REASON_REQUIRED");
  await ensureDataCreditoSchema();
  const authorizationId = input.authorizationId, mutationId = input.mutationId, environment = getDataCreditoPublicConfig().environment;
  const requestHash = createHash("sha256").update(JSON.stringify([authorizationId, reason, input.actorUserId])).digest("hex");
  return prisma.$transaction(async tx => {
    await requireCentral(tx, input.actorUserId);
    const preliminary = await tx.$queryRawUnsafe<Array<ManualSaleAuthorizationRow & {document: string}>>(`SELECT e.*,REGEXP_REPLACE(COALESCE(d."clienteDocumento",''),'[^0-9]','','g') AS document
      FROM "ManualSaleAuthorization" e JOIN "CreditoBorrador" d ON d."id"=e."solicitudId" WHERE e."id"=$1::uuid AND e."providerEnvironment"=$2`, authorizationId, environment);
    if (!preliminary[0]) fail("MANUAL_SALE_NOT_FOUND");
    const document = documentValue(preliminary[0].document), documentHash = hmacDataCreditoValue("document", document);
    if (documentHash !== preliminary[0].documentHash) fail("MANUAL_SALE_PROVIDER_SOURCE_MISMATCH");
    // Revocation only removes authority, so it remains possible on a newly
    // blacklisted customer while taking the exact same per-document lock first.
    await tx.$executeRawUnsafe("SELECT pg_advisory_xact_lock(hashtext($1))", `DOCUMENT_BLACKLIST:${document}`);
    await lockScope(tx, documentHash, environment, preliminary[0].solicitudId); await requireCentral(tx, input.actorUserId, true);
    const replay = await tx.$queryRawUnsafe<Array<{requestHash: string}>>('SELECT "requestHash" FROM "ManualSaleAuthorizationAudit" WHERE "mutationId"=$1::uuid AND "action"=\'REVOKED\' FOR UPDATE', mutationId);
    if (replay[0]) {
      if (replay[0].requestHash !== requestHash) fail("MANUAL_SALE_MUTATION_CONFLICT");
      const stored = await tx.$queryRawUnsafe<ManualSaleAuthorizationRow[]>('SELECT * FROM "ManualSaleAuthorization" WHERE "id"=$1::uuid', authorizationId);
      if (!stored[0]) fail("MANUAL_SALE_NOT_FOUND");
      return {authorization: normalize(stored[0]), idempotent: true};
    }
    const rows = await tx.$queryRawUnsafe<ManualSaleAuthorizationRow[]>(`UPDATE "ManualSaleAuthorization" SET "revokedAt"=clock_timestamp(),"claimTokenHash"=NULL,"claimExpiresAt"=NULL,"updatedAt"=clock_timestamp()
      WHERE "id"=$1::uuid AND "documentHash"=$2 AND "providerEnvironment"=$3 AND "consumedAt" IS NULL AND "revokedAt" IS NULL
        AND ("claimTokenHash" IS NULL OR "claimExpiresAt"<=clock_timestamp())
        AND NOT EXISTS(SELECT 1 FROM "FirmaSeguroProcess" f WHERE f."draftId"="ManualSaleAuthorization"."solicitudId")
        AND NOT EXISTS(SELECT 1 FROM "VeriffIdentityValidation" v WHERE v."draftId"="ManualSaleAuthorization"."solicitudId") RETURNING *`, authorizationId, documentHash, environment);
    if (!rows[0]) fail("MANUAL_SALE_NOT_REVOCABLE");
    const row = normalize(rows[0]);
    await tx.$executeRawUnsafe(`UPDATE "CreditoBorrador" SET "manualSaleAuthorizationId"=NULL,
      "estado"=CASE WHEN $3='RECHAZADO' THEN 'CERRADO' ELSE "estado" END,
      "closedReason"=CASE WHEN $3='RECHAZADO' THEN 'RECHAZADA' ELSE "closedReason" END,
      "closedAt"=CASE WHEN $3='RECHAZADO' THEN clock_timestamp() ELSE "closedAt" END,
      "payload"=COALESCE("payload",'{}'::jsonb)-ARRAY['manualSaleAuthorizationId','creditRiskExceptionId','creditAuthorizationKind','creditAuthorizationSource'],"updatedAt"=clock_timestamp()
      WHERE "id"=$1 AND "manualSaleAuthorizationId"=$2::uuid AND "creditoId" IS NULL`, row.solicitudId, row.id, row.sourceStatus);
    await audit(tx, row, "REVOKED", input.actorUserId, reason, mutationId, requestHash); return {authorization: row, idempotent: false};
  });
}
