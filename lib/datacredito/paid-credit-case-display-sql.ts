// Read-only projection of the separate authority for the single approved case.
// The decision and its maximum remain authoritative in the grant table.
import { DATACREDITO_MAX_SCORE } from "./policy";

export function activePaidCreditCaseSql(input: {
  draft: "d";
  assessment: "dc";
  allyId: 's."aliadoId"' | 'aliado."id"';
}) {
  const { draft: d, assessment: a, allyId } = input;
  return `EXISTS (
    SELECT 1 FROM "PaidCreditCaseAuthorization" paid_case
    WHERE paid_case."id" = ${d}."creditRiskExceptionId"
      AND paid_case."solicitudId" = ${d}."id" AND paid_case."solicitudId" = 7909
      AND paid_case."assessmentId" = ${a}."id"
      AND paid_case."assessmentId" = '27d9c5c1-ed96-40c5-8a3c-bd409159c990'::uuid
      AND paid_case."rootAssessmentId" = '27d9c5c1-ed96-40c5-8a3c-bd409159c990'::uuid
      AND COALESCE(${a}."reusedFromAssessmentId", ${a}."id") = paid_case."rootAssessmentId"
      AND paid_case."documentHash" = ${a}."documentHash"
      AND paid_case."surnameHash" = ${a}."surnameHash"
      AND paid_case."platform" = 'ANDROID' AND ${a}."platform" = paid_case."platform"
      AND paid_case."providerEnvironment" = ${a}."providerEnvironment"
      AND paid_case."userId" = ${d}."usuarioId" AND ${a}."userId" = paid_case."userId"
      AND paid_case."sellerId" IS NOT DISTINCT FROM ${d}."vendedorId"
      AND ${a}."sellerId" IS NOT DISTINCT FROM paid_case."sellerId"
      AND paid_case."sedeId" = ${d}."sedeId" AND ${a}."sedeId" = paid_case."sedeId"
      AND paid_case."aliadoId" IS NOT DISTINCT FROM ${allyId}
      AND ${a}."aliadoId" IS NOT DISTINCT FROM paid_case."aliadoId"
      AND UPPER(COALESCE(NULLIF(${d}."plataforma", ''), ${d}."payload"->>'plataformaDispositivo')) = paid_case."platform"
      AND ${d}."dataCreditoAssessmentId" = ${a}."id"
      AND (NULLIF(${d}."payload"->>'dataCreditoAssessmentId', '') IS NULL
        OR ${d}."payload"->>'dataCreditoAssessmentId' = ${a}."id"::text)
      AND ${d}."estado" = 'ABIERTO' AND ${d}."creditoId" IS NULL AND ${d}."closedReason" IS NULL
      AND COALESCE(${d}."expiresAt", ${d}."createdAt" + INTERVAL '15 days') > CURRENT_TIMESTAMP
      AND ${a}."status" = 'RECHAZADO' AND ${a}."decision" = 'RECHAZADO'
      AND ${a}."providerStatus" = 'ACCEPTED' AND ${a}."transactionCode" = '01' AND ${a}."errorCode" IS NULL
      AND ${a}."score" BETWEEN 0 AND ${DATACREDITO_MAX_SCORE}
      AND ${a}."offer"->>'decisionRule' = 'TOTAL_DELINQUENCY_THRESHOLD'
      AND paid_case."sourceDecisionRule" = ${a}."offer"->>'decisionRule'
      AND paid_case."providerStatus" = 'ACCEPTED' AND paid_case."transactionCode" = '01'
      AND paid_case."policyVersion" = ${a}."policyVersion"
      AND paid_case."policyRevisionId" = ${a}."policyRevisionId"
      AND paid_case."maxFinancedAmount" BETWEEN 1 AND 1500000
      AND jsonb_typeof(paid_case."offer"->'maxFinancedAmount') = 'number'
      AND (paid_case."offer"->>'maxFinancedAmount')::numeric = paid_case."maxFinancedAmount"
      AND paid_case."maxFinancedAmount" <= (${a}."offer"->>'maxFinancedAmount')::numeric
      AND (paid_case."offer" - 'maxFinancedAmount') = (${a}."offer" - 'maxFinancedAmount')
      AND ${a}."consumedAt" IS NULL AND ${a}."creditId" IS NULL AND ${a}."claimTokenHash" IS NULL
      AND ${a}."expiresAt" > CURRENT_TIMESTAMP AND ${a}."retainedUntil" > CURRENT_TIMESTAMP
      AND paid_case."riskAcknowledged" = TRUE
      AND paid_case."expiresAt" > CURRENT_TIMESTAMP
      AND paid_case."expiresAt" <= ${a}."expiresAt"
      AND paid_case."expiresAt" <= ${a}."retainedUntil"
      AND paid_case."expiresAt" <= COALESCE(${d}."expiresAt", ${d}."createdAt" + INTERVAL '15 days')
      AND paid_case."revokedAt" IS NULL AND paid_case."consumedAt" IS NULL AND paid_case."creditId" IS NULL
      AND EXISTS (SELECT 1 FROM "DataCreditoAssessment" root_assessment
        WHERE root_assessment."id" = paid_case."rootAssessmentId"
          AND root_assessment."documentHash" = paid_case."documentHash"
          AND root_assessment."surnameHash" = paid_case."surnameHash"
          AND root_assessment."platform" = paid_case."platform"
          AND root_assessment."providerEnvironment" = paid_case."providerEnvironment"
          AND root_assessment."status" = 'RECHAZADO' AND root_assessment."decision" = 'RECHAZADO'
          AND root_assessment."score" = ${a}."score"
          AND root_assessment."providerStatus" = 'ACCEPTED' AND root_assessment."transactionCode" = '01'
          AND root_assessment."errorCode" IS NULL AND root_assessment."reusedFromAssessmentId" IS NULL
          AND root_assessment."consumedAt" IS NULL AND root_assessment."creditId" IS NULL
          AND root_assessment."claimTokenHash" IS NULL
          AND root_assessment."expiresAt" > CURRENT_TIMESTAMP
          AND root_assessment."retainedUntil" > CURRENT_TIMESTAMP
          AND paid_case."expiresAt" <= root_assessment."expiresAt"
          AND paid_case."expiresAt" <= root_assessment."retainedUntil"
      )
      AND EXISTS (SELECT 1 FROM "Credito" paid_credit
        JOIN "CreditoBorrador" paid_draft ON paid_draft."id" = paid_case."solicitudId"
        WHERE paid_credit."id" = paid_case."paidCreditId" AND paid_credit."estado" <> 'ANULADO'
          AND REGEXP_REPLACE(COALESCE(paid_credit."clienteDocumento", ''), '[^0-9]', '', 'g') =
            REGEXP_REPLACE(COALESCE(paid_draft."clienteDocumento", ''), '[^0-9]', '', 'g')
          AND paid_credit."montoCredito" > 0 AND paid_credit."montoCredito" <= COALESCE((
            SELECT SUM(payment."valor") FROM "CreditoAbono" payment
            WHERE payment."creditoId" = paid_credit."id" AND payment."estado" <> 'ANULADO'
          ), 0)
      )
  )`;
}
