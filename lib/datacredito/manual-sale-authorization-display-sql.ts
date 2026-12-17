/** Internal aliases only. This proof is shared by factory and read models. */
export function activeManualSaleAuthorizationSql(input: {
  draft: "d"; assessment: "dc"; allyId: 's."aliadoId"' | 'aliado."id"';
}) {
  const {draft:d,assessment:a,allyId}=input;
  return `EXISTS (SELECT 1 FROM "ManualSaleAuthorization" manual_sale
    JOIN "DataCreditoAssessment" manual_root ON manual_root."id"=manual_sale."rootAssessmentId"
    WHERE manual_sale."id"=${d}."manualSaleAuthorizationId"
      AND manual_sale."solicitudId"=${d}."id" AND manual_sale."assessmentId"=${a}."id"
      AND manual_sale."rootAssessmentId"=COALESCE(${a}."reusedFromAssessmentId",${a}."id")
      AND manual_sale."documentHash"=${a}."documentHash" AND manual_sale."surnameHash"=${a}."surnameHash"
      AND manual_sale."platform"=${a}."platform" AND manual_sale."providerEnvironment"=${a}."providerEnvironment"
      AND manual_sale."userId"=${d}."usuarioId" AND manual_sale."userId"=${a}."userId"
      AND manual_sale."sellerId" IS NOT DISTINCT FROM ${d}."vendedorId" AND manual_sale."sellerId" IS NOT DISTINCT FROM ${a}."sellerId"
      AND manual_sale."sedeId"=${d}."sedeId" AND manual_sale."sedeId"=${a}."sedeId"
      AND manual_sale."aliadoId" IS NOT DISTINCT FROM ${allyId} AND manual_sale."aliadoId" IS NOT DISTINCT FROM ${a}."aliadoId"
      AND UPPER(COALESCE(NULLIF(${d}."plataforma",''),${d}."payload"->>'plataformaDispositivo'))=manual_sale."platform"
      AND ${d}."dataCreditoAssessmentId"=${a}."id"
      AND (NULLIF(${d}."payload"->>'dataCreditoAssessmentId','') IS NULL OR ${d}."payload"->>'dataCreditoAssessmentId'=${a}."id"::text)
      AND (NULLIF(${d}."payload"->>'clienteDocumento','') IS NULL OR REGEXP_REPLACE(${d}."payload"->>'clienteDocumento','[^0-9]','','g')=REGEXP_REPLACE(COALESCE(${d}."clienteDocumento",''),'[^0-9]','','g'))
      AND ${d}."estado"='ABIERTO' AND ${d}."creditoId" IS NULL AND ${d}."closedReason" IS NULL AND ${d}."creditRiskExceptionId" IS NULL
      AND COALESCE(${d}."expiresAt",${d}."createdAt"+INTERVAL '15 days')>CURRENT_TIMESTAMP
      AND manual_sale."sourceStatus"=${a}."status" AND manual_sale."sourceOffer" IS NOT DISTINCT FROM ${a}."offer"
      AND manual_sale."sourcePolicyVersion"=${a}."policyVersion" AND manual_sale."sourcePolicyRevisionId"=${a}."policyRevisionId"
      AND ${a}."providerStatus"='ACCEPTED' AND manual_sale."providerStatus"=${a}."providerStatus"
      AND manual_sale."transactionCode"=${a}."transactionCode" AND manual_sale."errorCode" IS NOT DISTINCT FROM ${a}."errorCode"
      AND ((${a}."status" IN ('APROBADO','RECHAZADO') AND ${a}."decision"=${a}."status" AND ${a}."transactionCode"='01' AND ${a}."errorCode" IS NULL)
        OR (${a}."status"='NO_EVALUADO' AND ${a}."decision" IS NULL AND ${a}."score" IS NULL AND ${a}."offer" IS NULL
          AND ${a}."transactionCode"='07' AND ${a}."errorCode"='NO_EVALUABLE_INFORMATION'))
      AND ${a}."consumedAt" IS NULL AND ${a}."creditId" IS NULL AND ${a}."claimTokenHash" IS NULL
      AND ${a}."retainedUntil">CURRENT_TIMESTAMP
      AND (${a}."status"='APROBADO' OR ${a}."expiresAt">CURRENT_TIMESTAMP)
      AND manual_sale."riskAcknowledged"=TRUE AND manual_sale."expiresAt">CURRENT_TIMESTAMP
      AND manual_sale."expiresAt"<=${a}."retainedUntil"
      AND (${a}."status"='APROBADO' OR manual_sale."expiresAt"<=${a}."expiresAt")
      AND manual_sale."expiresAt"<=COALESCE(${d}."expiresAt",${d}."createdAt"+INTERVAL '15 days')
      AND manual_sale."revokedAt" IS NULL AND manual_sale."consumedAt" IS NULL AND manual_sale."creditId" IS NULL
      AND manual_sale."maxFinancedAmount" BETWEEN 1 AND 100000000
      AND manual_sale."initialPaymentPercentage" BETWEEN 0 AND 100
      AND (manual_sale."offer"->>'maxFinancedAmount')::numeric=manual_sale."maxFinancedAmount"
      AND (manual_sale."offer"->>'initialPaymentPercentage')::float8=manual_sale."initialPaymentPercentage"
      AND (manual_sale."offer"-ARRAY['maxFinancedAmount','initialPaymentPercentage'])=(manual_sale."baselineOffer"-ARRAY['maxFinancedAmount','initialPaymentPercentage'])
      AND manual_root."documentHash"=manual_sale."documentHash" AND manual_root."surnameHash"=manual_sale."surnameHash"
      AND manual_root."platform"=manual_sale."platform" AND manual_root."providerEnvironment"=manual_sale."providerEnvironment"
      AND manual_root."status"=${a}."status" AND manual_root."decision" IS NOT DISTINCT FROM ${a}."decision"
      AND manual_root."score" IS NOT DISTINCT FROM ${a}."score" AND manual_root."offer" IS NOT DISTINCT FROM ${a}."offer"
      AND manual_root."providerStatus"='ACCEPTED' AND manual_root."transactionCode"=${a}."transactionCode"
      AND manual_root."errorCode" IS NOT DISTINCT FROM ${a}."errorCode" AND manual_root."reusedFromAssessmentId" IS NULL
      AND manual_root."consumedAt" IS NULL AND manual_root."creditId" IS NULL AND manual_root."claimTokenHash" IS NULL
      AND manual_root."retainedUntil">CURRENT_TIMESTAMP AND manual_sale."expiresAt"<=manual_root."retainedUntil"
      AND (${a}."status"='APROBADO' OR (manual_root."expiresAt">CURRENT_TIMESTAMP AND manual_sale."expiresAt"<=manual_root."expiresAt"))
  )`;
}
