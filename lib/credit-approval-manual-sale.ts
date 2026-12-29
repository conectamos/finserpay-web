import "server-only";
import type { ApprovalAssessment, ApprovalDatabase } from "@/lib/credit-approval";
import { DATACREDITO_MAX_SCORE } from "@/lib/datacredito/policy";

// The factory consumes Central's single-use authorization, never the original
// assessment. Only a finalized sale has this chain. An open draft, a matching
// document number or an INTERNAL_EXCEPTION marker alone grants nothing.
export async function readConsumedManualSale(
  db: ApprovalDatabase,
  creditId: number,
  platform: string | null,
): Promise<ApprovalAssessment | null> {
  if (!platform) return null;
  const rows = await db.$queryRawUnsafe<ApprovalAssessment[]>(`
    SELECT a."id", a."score", a."status", m."offer", m."id" AS "manualSaleAuthorizationId"
    FROM "ManualSaleAuthorization" m
    JOIN "Credito" c ON c."id" = m."creditId"
    JOIN "Sede" s ON s."id" = c."sedeId"
    JOIN "CreditoBorrador" d ON d."id" = m."solicitudId" AND d."creditoId" = c."id"
    JOIN "DataCreditoAssessment" a ON a."id" = m."assessmentId"
    JOIN "DataCreditoAssessment" original ON original."id" = m."rootAssessmentId"
    WHERE m."creditId" = $1 AND m."platform" = $2
      AND m."riskAcknowledged" AND m."revokedAt" IS NULL
      -- A grant must have been valid when consumed. It is not being used for a new sale.
      AND m."consumedAt" IS NOT NULL AND m."consumedAt" >= m."createdAt"
      AND m."consumedAt" < m."expiresAt" AND m."consumedAt" <= clock_timestamp()
      AND m."claimTokenHash" IS NULL AND m."claimExpiresAt" IS NULL
      AND d."estado" = 'CERRADO' AND d."closedReason" = 'FINALIZADA'
      AND d."manualSaleAuthorizationId" = m."id" AND d."creditRiskExceptionId" IS NULL
      AND d."dataCreditoAssessmentId" = a."id" AND UPPER(d."plataforma") = m."platform"
      AND m."sedeId" = c."sedeId" AND m."sedeId" = d."sedeId" AND m."sedeId" = a."sedeId"
      AND m."aliadoId" = s."aliadoId" AND m."aliadoId" = a."aliadoId"
      AND m."userId" = c."usuarioId" AND m."userId" = d."usuarioId" AND m."userId" = a."userId"
      AND m."sellerId" IS NOT DISTINCT FROM c."vendedorId"
      AND m."sellerId" IS NOT DISTINCT FROM d."vendedorId"
      AND m."sellerId" IS NOT DISTINCT FROM a."sellerId"
      AND REGEXP_REPLACE(c."clienteDocumento",'[^0-9]','','g') = REGEXP_REPLACE(d."clienteDocumento",'[^0-9]','','g')
      AND REGEXP_REPLACE(c."clienteDocumento",'[^0-9]','','g') = c."contratoSnapshot" #>> '{cliente,cedula}'
      AND REGEXP_REPLACE(c."clienteDocumento",'[^0-9]','','g') = c."contratoSnapshot" #>> '{financiero,selloFinanciero,snapshot,documento}'
      AND RIGHT(REGEXP_REPLACE(c."clienteDocumento",'[^0-9]','','g'),4) = a."documentLast4"
      AND c."saldoBaseFinanciado" > 0 AND c."saldoBaseFinanciado" <= m."maxFinancedAmount"
      AND c."cuotaInicial" >= c."valorEquipoTotal" * m."initialPaymentPercentage" / 100.0 - 0.01
      AND c."contratoSnapshot" @> jsonb_build_object(
        'creditAuthorization', jsonb_build_object(
          'source','INTERNAL_EXCEPTION', 'authorizationKind','MANUAL_SALE',
          'exceptionId',m."id", 'assessmentId',a."id", 'providerStatus',m."sourceStatus",
          'policyVersion',m."policyVersion", 'policyRevisionId',m."policyRevisionId"),
        'comisiones', jsonb_build_object('solicitudId',d."id", 'dataCreditoAssessmentId',a."id"),
        'financiero', jsonb_build_object('dataCredito',jsonb_build_object(
          'authorizationSource','INTERNAL_EXCEPTION', 'authorizationKind','MANUAL_SALE',
          'creditRiskExceptionId',m."id", 'assessmentId',a."id", 'providerStatus',m."sourceStatus",
          'policyVersion',m."policyVersion", 'policyRevisionId',m."policyRevisionId",
          'maxFinancedAmount',m."maxFinancedAmount", 'resolvedMaxFinancedAmount',m."maxFinancedAmount")))
      AND c."contratoSnapshot" #> '{creditAuthorization,offer}' = m."offer"
      AND m."documentHash" = a."documentHash" AND m."surnameHash" = a."surnameHash"
      AND m."providerEnvironment" = a."providerEnvironment" AND m."platform" = a."platform"
      AND m."providerStatus" = 'ACCEPTED' AND a."providerStatus" = m."providerStatus"
      AND m."sourcePolicyVersion" = a."policyVersion" AND m."sourcePolicyRevisionId" = a."policyRevisionId"
      AND m."sourceStatus" = a."status" AND m."sourceOffer" IS NOT DISTINCT FROM a."offer"
      AND m."transactionCode" = a."transactionCode" AND m."errorCode" IS NOT DISTINCT FROM a."errorCode"
      AND a."retainedUntil" > CURRENT_TIMESTAMP AND a."creditId" IS NULL AND a."consumedAt" IS NULL
      AND a."claimTokenHash" IS NULL
      AND ((a."status" IN ('APROBADO','RECHAZADO') AND a."decision" = a."status"
            AND a."transactionCode" = '01' AND a."errorCode" IS NULL AND a."score" BETWEEN -1 AND ${DATACREDITO_MAX_SCORE}
            AND m."termsSource" = 'ASSESSMENT_OFFER' AND a."offer" = m."baselineOffer")
        OR (a."status" = 'NO_EVALUADO' AND a."decision" IS NULL AND a."score" IS NULL AND a."offer" IS NULL
            AND a."transactionCode" = '07' AND a."errorCode" = 'NO_EVALUABLE_INFORMATION'
            AND m."termsSource" = 'ASSIGNED_NO_INFORMATION_BAND'))
      AND original."id" = COALESCE(a."reusedFromAssessmentId",a."id")
      AND original."reusedFromAssessmentId" IS NULL AND original."retainedUntil" > CURRENT_TIMESTAMP
      AND original."documentHash" = m."documentHash" AND original."surnameHash" = m."surnameHash"
      AND original."providerEnvironment" = m."providerEnvironment" AND original."platform" = m."platform"
      AND original."status" = a."status" AND original."score" IS NOT DISTINCT FROM a."score"
      AND original."decision" IS NOT DISTINCT FROM a."decision" AND original."offer" IS NOT DISTINCT FROM a."offer"
      AND original."providerStatus" = 'ACCEPTED' AND original."transactionCode" = a."transactionCode"
      AND original."errorCode" IS NOT DISTINCT FROM a."errorCode"
      AND original."creditId" IS NULL AND original."consumedAt" IS NULL AND original."claimTokenHash" IS NULL
      AND EXISTS (
        SELECT 1 FROM "ManualSaleAuthorizationAudit" audit
        WHERE audit."authorizationId" = m."id" AND audit."solicitudId" = d."id"
          AND audit."assessmentId" = a."id" AND audit."documentHash" = m."documentHash"
        HAVING bool_or(audit."action" = 'AUTHORIZED' AND audit."actorUserId" = m."actorUserId")
          AND bool_or(audit."action" = 'CONSUMED') AND NOT bool_or(audit."action" = 'REVOKED')
      )
    FOR SHARE OF m, d, a, original`, creditId, platform);
  return rows.length === 1 ? rows[0] : null;
}
