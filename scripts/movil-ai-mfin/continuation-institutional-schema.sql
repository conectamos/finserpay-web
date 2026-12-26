-- Candidate after institutional-binding-schema.sql and continuation-schema.sql. Separate FINSER install approval required.
CREATE TABLE finser_movil_capture.institutional_draft_link (
  draft_ref text PRIMARY KEY CHECK(draft_ref ~ '^MFIN-B-[a-f0-9]{32}$'),
  case_ref text NOT NULL, ally_id bigint NOT NULL CHECK(ally_id>0),
  result_ref text NOT NULL UNIQUE REFERENCES finser_movil_capture.institutional_assessment_link(result_ref),
  draft_id integer NOT NULL UNIQUE CHECK(draft_id>0),
  binding_digest text NOT NULL CHECK(binding_digest ~ '^[a-f0-9]{64}$'),
  proof_source text NOT NULL CHECK(proof_source IN ('institutional-verified','fixture')),
  FOREIGN KEY(case_ref,ally_id) REFERENCES finser_movil_capture.capture_case(case_ref,ally_id)
);
ALTER TABLE finser_movil_capture.institutional_draft_link ENABLE ROW LEVEL SECURITY;
CREATE POLICY ally_scope ON finser_movil_capture.institutional_draft_link TO finser_movil_capture_runtime,finser_movil_institutional_writer
  USING(ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint)
  WITH CHECK(ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint);
REVOKE ALL ON finser_movil_capture.institutional_draft_link FROM PUBLIC,finser_movil_capture_runtime,finser_movil_institutional_writer;
GRANT SELECT ON finser_movil_capture.institutional_draft_link TO finser_movil_capture_runtime,finser_movil_institutional_writer;
GRANT INSERT ON finser_movil_capture.institutional_draft_link TO finser_movil_institutional_writer;

-- The protected payload is returned exclusively inside FINSER to its accredited validator. No document returned by an external route.
CREATE FUNCTION finser_movil_capture.private_continuation_draft(p_case text,p_result text,p_draft integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('updatedAt',to_char(b."updatedAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'expiresAt',to_char(b."expiresAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'payload',b.payload)
  FROM finser_movil_capture.institutional_assessment_link l
  JOIN finser_movil_capture.institutional_case_authority auth ON auth.event_ref=l.consent_event_ref AND auth.case_ref=l.case_ref AND auth.ally_id=l.ally_id
  JOIN finser_movil_capture.capture_case c ON c.case_ref=l.case_ref AND c.ally_id=l.ally_id
  JOIN public."DataCreditoAssessment" a ON a.id=l.assessment_id
  JOIN public."CreditoBorrador" b ON b.id=p_draft AND b."dataCreditoAssessmentId"=a.id
  JOIN public."Sede" s ON s.id=b."sedeId" AND s."aliadoId"=l.ally_id AND s.activa
  WHERE l.case_ref=p_case AND l.result_ref=p_result AND l.ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint
    AND c.state='captured' AND c.data#>'{grant,event}'=auth.consent AND c.data->'lastConsentEvent'=auth.consent AND auth.consent->>'decision'='granted'
    AND c.data#>>'{latestResult,resultRef}'=l.result_ref AND c.data#>>'{latestResult,status}'='eligible'
    AND b."usuarioId"=(auth.business_scope->>'userId')::integer AND b."vendedorId"=(auth.business_scope->>'sellerId')::integer AND b."sedeId"=(auth.business_scope->>'sedeId')::integer
    AND a."aliadoId"=l.ally_id AND a."userId"=b."usuarioId" AND a."sellerId"=b."vendedorId" AND a."sedeId"=b."sedeId"
    AND b.estado='ABIERTO' AND b."currentStep"=1 AND b."identitySigningReachedAt" IS NULL AND b."withdrawalRequestedAt" IS NULL AND b."creditoId" IS NULL AND b."closedAt" IS NULL
    AND b."expiresAt">clock_timestamp() AND a."expiresAt">clock_timestamp() AND a."retainedUntil">clock_timestamp() AND a.status='APROBADO' AND a."consumedAt" IS NULL AND a."creditId" IS NULL
    AND a."claimedAt" IS NULL AND b.plataforma=a.platform AND b.plataforma=auth.commercial->>'platform' AND jsonb_typeof(b.payload)='object'
    AND (NULLIF(b.payload->>'dataCreditoAssessmentId','') IS NULL OR b.payload->>'dataCreditoAssessmentId'=a.id::text)
    AND regexp_replace(COALESCE(b."clienteDocumento",''),'[^0-9]','','g')=regexp_replace(COALESCE(b.payload->>'clienteDocumento',''),'[^0-9]','','g')
    AND regexp_replace(COALESCE(b."clienteDocumento",''),'[^0-9]','','g') ~ '^[0-9]{3,13}$'
    AND right(regexp_replace(COALESCE(b."clienteDocumento",''),'[^0-9]','','g'),4)=a."documentLast4"
    AND NOT EXISTS(SELECT 1 FROM finser_movil_capture.institutional_case_authority later WHERE later.case_ref=l.case_ref AND later.occurred_at>auth.occurred_at)
$$;
CREATE FUNCTION finser_movil_capture.continuation_draft_for_link(p_case text,p_result text,p_draft integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT finser_movil_capture.private_continuation_draft(p_case,p_result,p_draft)
$$;
CREATE FUNCTION finser_movil_capture.read_linked_continuation_draft(p_case text,p_draft_ref text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT finser_movil_capture.private_continuation_draft(d.case_ref,d.result_ref,d.draft_id)
  FROM finser_movil_capture.institutional_draft_link d WHERE d.case_ref=p_case AND d.draft_ref=p_draft_ref
    AND d.ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint
$$;
CREATE FUNCTION finser_movil_capture.enforce_institutional_draft_link() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM finser_movil_capture.institutional_assessment_link l JOIN finser_movil_capture.institutional_case_authority b ON b.event_ref=l.consent_event_ref
    WHERE l.case_ref=NEW.case_ref AND l.ally_id=NEW.ally_id AND l.result_ref=NEW.result_ref AND b.proof_source=NEW.proof_source)
    OR finser_movil_capture.private_continuation_draft(NEW.case_ref,NEW.result_ref,NEW.draft_id) IS NULL THEN
    RAISE EXCEPTION 'institutional draft conflict' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER enforce_institutional_draft_link BEFORE INSERT ON finser_movil_capture.institutional_draft_link FOR EACH ROW EXECUTE FUNCTION finser_movil_capture.enforce_institutional_draft_link();
REVOKE ALL ON FUNCTION finser_movil_capture.private_continuation_draft(text,text,integer),finser_movil_capture.continuation_draft_for_link(text,text,integer),finser_movil_capture.read_linked_continuation_draft(text,text),finser_movil_capture.enforce_institutional_draft_link() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finser_movil_capture.read_linked_continuation_draft(text,text) TO finser_movil_capture_runtime,finser_movil_institutional_writer;
GRANT EXECUTE ON FUNCTION finser_movil_capture.continuation_draft_for_link(text,text,integer) TO finser_movil_institutional_writer;

-- Bind every new continuation reservation to the current protected mapping and the exact granted consent/assessment.
-- This is installed only as part of the institutional bundle, after continuation-schema.sql.
CREATE FUNCTION finser_movil_capture.enforce_current_continuation_authority() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE grant_data jsonb;
BEGIN
  grant_data:=NEW.data->'grant';
  IF NOT EXISTS(SELECT 1 FROM finser_movil_capture.institutional_draft_link d
    JOIN finser_movil_capture.institutional_assessment_link l ON l.result_ref=d.result_ref AND l.case_ref=d.case_ref AND l.ally_id=d.ally_id
    JOIN finser_movil_capture.institutional_case_authority b ON b.event_ref=l.consent_event_ref AND b.case_ref=d.case_ref AND b.ally_id=d.ally_id
    WHERE d.case_ref=NEW.case_ref AND d.draft_ref=NEW.draft_ref AND d.ally_id=NEW.ally_id
      AND b.consent->>'decision'='granted' AND b.proof_source=d.proof_source AND l.assessment_id::text=grant_data->>'assessmentId' AND d.draft_id=(grant_data->>'draftId')::integer
      AND b.business_scope=grant_data->'scope' AND b.consent->>'consentRef'=grant_data->>'consentRef' AND b.consent->>'actDigest'=grant_data->>'actDigest' AND b.consent->>'authorizationDigest'=grant_data->>'authorizationDigest'
      AND b.valid_until>clock_timestamp() AND l.valid_until>clock_timestamp()
      AND finser_movil_capture.private_continuation_draft(d.case_ref,d.result_ref,d.draft_id) IS NOT NULL) THEN
    RAISE EXCEPTION 'institutional continuation conflict' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER enforce_current_continuation_authority BEFORE INSERT OR UPDATE ON finser_movil_capture.draft_continuation FOR EACH ROW EXECUTE FUNCTION finser_movil_capture.enforce_current_continuation_authority();
REVOKE ALL ON FUNCTION finser_movil_capture.enforce_current_continuation_authority() FROM PUBLIC;
