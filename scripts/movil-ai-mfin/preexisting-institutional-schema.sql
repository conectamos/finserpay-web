-- Candidate segregated source for an actually pre-existing, independently reviewed FINSER evaluation/draft.
-- Install after continuation-institutional-schema.sql and institutional-installation-schema.sql. No historical capture is synthesized.
CREATE TABLE finser_movil_capture.preexisting_assessment_link (
  case_ref text PRIMARY KEY CHECK(case_ref ~ '^MFIN-[a-f0-9]{32}$'),ally_id bigint NOT NULL CHECK(ally_id>0),consent_event_ref text NOT NULL,
  result_ref text UNIQUE NOT NULL CHECK(result_ref ~ '^MFIN-R-[a-f0-9]{32}$'),draft_ref text UNIQUE NOT NULL CHECK(draft_ref ~ '^MFIN-B-[a-f0-9]{32}$'),
  expedient_ref text UNIQUE NOT NULL CHECK(expedient_ref ~ '^MFIN-X-[a-f0-9]{32}$'),
  assessment_id uuid UNIQUE NOT NULL,draft_id integer UNIQUE NOT NULL CHECK(draft_id>0),source_digest text NOT NULL CHECK(source_digest ~ '^[a-f0-9]{64}$'),
  review_digest text NOT NULL CHECK(review_digest ~ '^[a-f0-9]{64}$'),holder_evidence_digest text NOT NULL CHECK(holder_evidence_digest ~ '^[a-f0-9]{64}$'),
  identity_binding_digest text NOT NULL CHECK(identity_binding_digest ~ '^[a-f0-9]{64}$'),draft_binding_digest text NOT NULL CHECK(draft_binding_digest ~ '^[a-f0-9]{64}$'),
  proof_source text NOT NULL CHECK(proof_source IN ('institutional-verified','fixture')),verified_at timestamptz NOT NULL,valid_until timestamptz NOT NULL CHECK(valid_until>verified_at),
  FOREIGN KEY(case_ref,ally_id,consent_event_ref) REFERENCES finser_movil_capture.institutional_case_authority(case_ref,ally_id,event_ref)
);
ALTER TABLE finser_movil_capture.preexisting_assessment_link ENABLE ROW LEVEL SECURITY;
CREATE POLICY ally_scope ON finser_movil_capture.preexisting_assessment_link TO finser_movil_capture_runtime,finser_movil_institutional_writer
  USING(ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint) WITH CHECK(ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint);
REVOKE ALL ON finser_movil_capture.preexisting_assessment_link FROM PUBLIC,finser_movil_capture_runtime,finser_movil_institutional_writer;
GRANT SELECT ON finser_movil_capture.preexisting_assessment_link TO finser_movil_capture_runtime,finser_movil_institutional_writer;
GRANT INSERT ON finser_movil_capture.preexisting_assessment_link TO finser_movil_institutional_writer;

CREATE FUNCTION finser_movil_capture.private_preexisting_source(p_case text,p_event text,p_assessment uuid,p_draft integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('assessment',jsonb_build_object('platform',a.platform,'providerEnvironment',a."providerEnvironment",'status',a.status,
      'occurredAt',to_char(a."updatedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'expiresAt',to_char(a."expiresAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'policyRevisionId',a."policyRevisionId",'policyVersion',a."policyVersion",'offerPolicyVersion',a.offer->'policyVersion','policySettings',rev.policy->'financialSettings',
      'terms',jsonb_build_object('initialPaymentPercentage',a.offer->'initialPaymentPercentage','maxFinancedAmount',a.offer->'maxFinancedAmount','installmentCount',a.offer->'installmentCount','maxInstallmentAmount',a.offer->'maxInstallmentAmount','financialSettings',a.offer->'financialSettings'),
      'consentVersion',a."consentVersion",'consentHash',trim(a."consentHash"),'consentAt',to_char(a."consentAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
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
CREATE FUNCTION finser_movil_capture.preexisting_source_for_link(p_case text,p_event text,p_assessment uuid,p_draft integer,p_document_hash text,p_surname_hash text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT finser_movil_capture.private_preexisting_source(p_case,p_event,p_assessment,p_draft) FROM public."DataCreditoAssessment" WHERE id=p_assessment AND "documentHash"=p_document_hash AND "surnameHash"=p_surname_hash
$$;
CREATE FUNCTION finser_movil_capture.read_linked_preexisting_source(p_case text,p_result text,p_draft_ref text,p_document_hash text,p_surname_hash text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT finser_movil_capture.private_preexisting_source(l.case_ref,l.consent_event_ref,l.assessment_id,l.draft_id)
  FROM finser_movil_capture.preexisting_assessment_link l JOIN public."DataCreditoAssessment" a ON a.id=l.assessment_id
  WHERE l.case_ref=p_case AND l.result_ref=p_result AND l.draft_ref=p_draft_ref AND l.ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint AND l.valid_until>clock_timestamp() AND a."documentHash"=p_document_hash AND a."surnameHash"=p_surname_hash
$$;
CREATE FUNCTION finser_movil_capture.enforce_preexisting_link() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.case_ref,1));
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.assessment_id::text,3));
  IF EXISTS(SELECT 1 FROM finser_movil_capture.capture_case WHERE case_ref=NEW.case_ref) OR EXISTS(SELECT 1 FROM finser_movil_capture.institutional_assessment_link WHERE assessment_id=NEW.assessment_id)
    OR NOT EXISTS(SELECT 1 FROM finser_movil_capture.institutional_case_authority b WHERE b.case_ref=NEW.case_ref AND b.ally_id=NEW.ally_id AND b.event_ref=NEW.consent_event_ref AND b.proof_source=NEW.proof_source AND NEW.valid_until<=b.valid_until)
    OR finser_movil_capture.private_preexisting_source(NEW.case_ref,NEW.consent_event_ref,NEW.assessment_id,NEW.draft_id) IS NULL THEN RAISE EXCEPTION 'preexisting assessment conflict' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER enforce_preexisting_link BEFORE INSERT ON finser_movil_capture.preexisting_assessment_link FOR EACH ROW EXECUTE FUNCTION finser_movil_capture.enforce_preexisting_link();
REVOKE ALL ON FUNCTION finser_movil_capture.private_preexisting_source(text,text,uuid,integer),finser_movil_capture.preexisting_source_for_link(text,text,uuid,integer,text,text),finser_movil_capture.read_linked_preexisting_source(text,text,text,text,text),finser_movil_capture.enforce_preexisting_link() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finser_movil_capture.preexisting_source_for_link(text,text,uuid,integer,text,text) TO finser_movil_institutional_writer;
GRANT EXECUTE ON FUNCTION finser_movil_capture.read_linked_preexisting_source(text,text,text,text,text) TO finser_movil_capture_runtime,finser_movil_institutional_writer;

-- The existing continuation guard is extended only by a separate, verified pre-existing escrow. Both paths require source-current consent.
CREATE OR REPLACE FUNCTION finser_movil_capture.enforce_current_continuation_authority() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE grant_data jsonb;
BEGIN
  grant_data:=NEW.data->'grant';
  IF NOT EXISTS(SELECT 1 FROM finser_movil_capture.institutional_draft_link d JOIN finser_movil_capture.institutional_assessment_link l ON l.result_ref=d.result_ref AND l.case_ref=d.case_ref AND l.ally_id=d.ally_id
    JOIN finser_movil_capture.institutional_case_authority b ON b.event_ref=l.consent_event_ref AND b.case_ref=d.case_ref AND b.ally_id=d.ally_id
    WHERE d.case_ref=NEW.case_ref AND d.draft_ref=NEW.draft_ref AND d.ally_id=NEW.ally_id AND b.consent->>'decision'='granted' AND b.proof_source=d.proof_source AND l.assessment_id::text=grant_data->>'assessmentId' AND d.draft_id=(grant_data->>'draftId')::integer
    AND b.business_scope=grant_data->'scope' AND b.consent->>'consentRef'=grant_data->>'consentRef' AND b.consent->>'actDigest'=grant_data->>'actDigest' AND b.consent->>'authorizationDigest'=grant_data->>'authorizationDigest' AND b.valid_until>clock_timestamp() AND l.valid_until>clock_timestamp()
    AND finser_movil_capture.private_continuation_draft(d.case_ref,d.result_ref,d.draft_id) IS NOT NULL)
  AND NOT EXISTS(SELECT 1 FROM finser_movil_capture.preexisting_assessment_link l JOIN finser_movil_capture.institutional_case_authority b ON b.event_ref=l.consent_event_ref AND b.case_ref=l.case_ref AND b.ally_id=l.ally_id
    WHERE l.case_ref=NEW.case_ref AND l.draft_ref=NEW.draft_ref AND l.ally_id=NEW.ally_id AND b.consent->>'decision'='granted' AND b.proof_source=l.proof_source AND l.assessment_id::text=grant_data->>'assessmentId' AND l.draft_id=(grant_data->>'draftId')::integer
    AND b.business_scope=grant_data->'scope' AND b.consent->>'consentRef'=grant_data->>'consentRef' AND b.consent->>'actDigest'=grant_data->>'actDigest' AND b.consent->>'authorizationDigest'=grant_data->>'authorizationDigest' AND b.valid_until>clock_timestamp() AND l.valid_until>clock_timestamp()
    AND finser_movil_capture.private_preexisting_source(l.case_ref,l.consent_event_ref,l.assessment_id,l.draft_id) IS NOT NULL) THEN RAISE EXCEPTION 'institutional continuation conflict' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION finser_movil_capture.forbid_capture_for_preexisting() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.case_ref,1));
  IF EXISTS(SELECT 1 FROM finser_movil_capture.preexisting_assessment_link p WHERE p.case_ref=NEW.case_ref) THEN
    RAISE EXCEPTION 'preexisting case already linked' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER forbid_capture_for_preexisting BEFORE INSERT ON finser_movil_capture.capture_case FOR EACH ROW EXECUTE FUNCTION finser_movil_capture.forbid_capture_for_preexisting();
CREATE FUNCTION finser_movil_capture.forbid_double_assessment_lane() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.assessment_id::text,3));
  IF EXISTS(SELECT 1 FROM finser_movil_capture.preexisting_assessment_link WHERE assessment_id=NEW.assessment_id) THEN
    RAISE EXCEPTION 'preexisting assessment already linked' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER forbid_double_assessment_lane BEFORE INSERT ON finser_movil_capture.institutional_assessment_link FOR EACH ROW EXECUTE FUNCTION finser_movil_capture.forbid_double_assessment_lane();
REVOKE ALL ON FUNCTION finser_movil_capture.forbid_capture_for_preexisting(),finser_movil_capture.forbid_double_assessment_lane() FROM PUBLIC;
