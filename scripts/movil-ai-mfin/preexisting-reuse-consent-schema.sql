-- Additive candidate: preserve the installed 13dd manifest and risk-only capture constraint.
-- Execute in a separately authorized transaction with all financial gates off.
DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='finser_movil_capture.institutional_case_authority'::regclass AND conname='institutional_case_authority_consent_check' AND pg_get_constraintdef(oid) LIKE '%valid_consent%')
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='finser_movil_capture.institutional_case_authority'::regclass AND conname='institutional_case_authority_check1' AND pg_get_constraintdef(oid) LIKE '%f95d0753f63720d0e7569fc5e9b95d8d81007b0a69075e617fc8aa9d72570ee7%')
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='finser_movil_capture.provider_proof_receipt'::regclass AND conname='provider_proof_receipt_kind_check' AND pg_get_constraintdef(oid) LIKE '%preexisting-quote-source%')
  THEN RAISE EXCEPTION 'unexpected authority schema revision'; END IF;
END $$;
CREATE FUNCTION finser_movil_capture.valid_institutional_consent(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT (finser_movil_capture.valid_consent(value)
    AND value->>'actDigest'='f95d0753f63720d0e7569fc5e9b95d8d81007b0a69075e617fc8aa9d72570ee7') OR
    (finser_movil_capture.exact_keys(value,ARRAY['eventRef','caseRef','consentRef','consentVersion','decision','occurredAt','actDigest','authorizationDigest'])
    AND value->>'eventRef' ~ '^MFIN-E-[a-f0-9]{32}$' AND value->>'caseRef' ~ '^MFIN-[a-f0-9]{32}$' AND value->>'consentRef' ~ '^MFIN-C-[a-f0-9]{32}$'
    AND value->>'consentVersion'='reuse-finser-v1' AND value->>'decision' IN ('granted','denied')
    AND value->>'occurredAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$'
    AND value->>'actDigest'='e47283dc2cc237451c6aa4dc6f38a3c5881d64aacf6cc55c13272664e9128128' AND value->>'authorizationDigest' ~ '^[a-f0-9]{64}$') IS TRUE
$$;
ALTER TABLE finser_movil_capture.institutional_case_authority DROP CONSTRAINT institutional_case_authority_consent_check;
ALTER TABLE finser_movil_capture.institutional_case_authority DROP CONSTRAINT institutional_case_authority_check1;
ALTER TABLE finser_movil_capture.institutional_case_authority ADD CONSTRAINT institutional_case_authority_consent_version_check CHECK(finser_movil_capture.valid_institutional_consent(consent));
ALTER TABLE finser_movil_capture.institutional_case_authority ADD CONSTRAINT institutional_case_authority_binding_check CHECK((consent->>'eventRef'=event_ref AND consent->>'caseRef'=case_ref AND (consent->>'occurredAt')::timestamptz=occurred_at
    AND business_scope->>'role'='seller' AND (business_scope->>'allyId')::bigint=ally_id
    AND (business_scope->>'sedeId')::bigint>0 AND (business_scope->>'userId')::bigint>0 AND (business_scope->>'sellerId')::bigint>0) IS TRUE);
REVOKE ALL ON FUNCTION finser_movil_capture.valid_institutional_consent(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finser_movil_capture.valid_institutional_consent(jsonb) TO finser_movil_institutional_writer,finser_movil_capture_runtime;
ALTER TABLE finser_movil_capture.provider_proof_receipt DROP CONSTRAINT provider_proof_receipt_kind_check;
ALTER TABLE finser_movil_capture.provider_proof_receipt ADD CONSTRAINT provider_proof_receipt_kind_check
  CHECK(kind IN ('case','assessment-review','preexisting-review','operator-access','holder-session','draft','draft-context','individual-plan','preexisting-quote-source','historical-assessment-consent'));

-- The existing restricted reader projects creation time exclusively for the reuse act. No change in existing risk-act source digests.
CREATE OR REPLACE FUNCTION finser_movil_capture.private_preexisting_source(p_case text,p_event text,p_assessment uuid,p_draft integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('assessment',jsonb_build_object('platform',a.platform,'providerEnvironment',a."providerEnvironment",'status',a.status,
      'occurredAt',to_char(a."updatedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'expiresAt',to_char(a."expiresAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'policyRevisionId',a."policyRevisionId",'policyVersion',a."policyVersion",'offerPolicyVersion',a.offer->'policyVersion','policySettings',rev.policy->'financialSettings',
      'terms',jsonb_build_object('initialPaymentPercentage',a.offer->'initialPaymentPercentage','maxFinancedAmount',a.offer->'maxFinancedAmount','installmentCount',a.offer->'installmentCount','maxInstallmentAmount',a.offer->'maxInstallmentAmount','financialSettings',a.offer->'financialSettings'),
      'consentVersion',a."consentVersion",'consentHash',trim(a."consentHash"),'consentAt',to_char(a."consentAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) || CASE WHEN b.consent->>'consentVersion'='reuse-finser-v1' THEN jsonb_build_object('createdAt',to_char(a."createdAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ELSE '{}'::jsonb END,
    'draft',jsonb_build_object('updatedAt',to_char(d."updatedAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'expiresAt',to_char(d."expiresAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'payload',d.payload))
  FROM finser_movil_capture.institutional_case_authority b
  JOIN public."DataCreditoAssessment" a ON a.id=p_assessment AND a."aliadoId"=b.ally_id AND a."userId"=(b.business_scope->>'userId')::integer AND a."sellerId"=(b.business_scope->>'sellerId')::integer AND a."sedeId"=(b.business_scope->>'sedeId')::integer
  JOIN public."CreditoBorrador" d ON d.id=p_draft AND d."dataCreditoAssessmentId"=a.id AND d."usuarioId"=a."userId" AND d."vendedorId"=a."sellerId" AND d."sedeId"=a."sedeId"
  JOIN public."Sede" s ON s.id=d."sedeId" AND s."aliadoId"=b.ally_id AND s.activa
  JOIN public."Aliado" ally ON ally.id=b.ally_id AND ally.activo
  JOIN public."DataCreditoPolicyProfile" profile ON profile.id=ally."dataCreditoPolicyId" AND profile.active
  JOIN public."DataCreditoPolicyRevision" rev ON rev.id=a."policyRevisionId" AND rev."profileId"=profile.id AND rev.version=a."policyVersion"
  WHERE b.case_ref=p_case AND b.event_ref=p_event AND b.ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint AND b.consent->>'decision'='granted' AND b.valid_until>clock_timestamp()
    AND d.estado='ABIERTO' AND d."currentStep"=1 AND d."identitySigningReachedAt" IS NULL AND d."withdrawalRequestedAt" IS NULL AND d."creditoId" IS NULL AND d."closedAt" IS NULL
    AND d."expiresAt">clock_timestamp() AND a."expiresAt">clock_timestamp() AND a."retainedUntil">clock_timestamp() AND a.status='APROBADO' AND a.decision='APROBADO' AND a."consumedAt" IS NULL AND a."creditId" IS NULL AND a."claimedAt" IS NULL AND a."reusedFromAssessmentId" IS NULL
    AND (b.proof_source='institutional-verified' AND lower(a."providerEnvironment") IN ('prod','production') OR b.proof_source='fixture' AND a."providerEnvironment"='fixture')
    AND d.plataforma=a.platform AND a.platform=b.commercial->>'platform' AND jsonb_typeof(d.payload)='object'
    AND (NULLIF(d.payload->>'dataCreditoAssessmentId','') IS NULL OR d.payload->>'dataCreditoAssessmentId'=a.id::text)
    AND regexp_replace(COALESCE(d."clienteDocumento",''),'[^0-9]','','g')=regexp_replace(COALESCE(d.payload->>'clienteDocumento',''),'[^0-9]','','g')
    AND regexp_replace(COALESCE(d."clienteDocumento",''),'[^0-9]','','g') ~ '^[0-9]{3,13}$'
    AND right(regexp_replace(COALESCE(d."clienteDocumento",''),'[^0-9]','','g'),4)=a."documentLast4"
    AND NOT EXISTS(SELECT 1 FROM public."DataCreditoPolicyRevision" newer WHERE newer."profileId"=profile.id AND newer.version>rev.version)
    AND NOT EXISTS(SELECT 1 FROM finser_movil_capture.institutional_case_authority later WHERE later.case_ref=b.case_ref AND later.occurred_at>b.occurred_at)
$$;
